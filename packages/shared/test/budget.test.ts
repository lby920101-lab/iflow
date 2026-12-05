import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODEL_PRICES,
  applyMultiplier,
  applyMultiplierToMicros,
  computeBaseCostCents,
  computeBaseCostMicros,
  divRoundHalfUp,
  microsToCents,
  normalizeModelName,
  selectPrice,
  type ModelPrice,
  type UsageTokens,
} from '../src/budget.js';

/** 测试辅助：从默认价里取一行，缺失即测试失败（避免非空断言）。 */
function defaultPrice(model: string): ModelPrice {
  const found = DEFAULT_MODEL_PRICES.find((price) => price.model === model);
  if (found === undefined) throw new Error(`DEFAULT_MODEL_PRICES 缺少模型 ${model}`);
  return found;
}

const flash = defaultPrice('deepseek-flash');

describe('divRoundHalfUp', () => {
  it('rounds half up at the cent boundary', () => {
    expect(divRoundHalfUp(1_500_000, 1_000_000)).toBe(2);
    expect(divRoundHalfUp(500_000, 1_000_000)).toBe(1);
    expect(divRoundHalfUp(499_999, 1_000_000)).toBe(0);
    expect(divRoundHalfUp(0, 1_000_000)).toBe(0);
    expect(divRoundHalfUp(1_999_999, 1_000_000)).toBe(2);
  });

  it('rejects negative, non-integer and zero-denominator inputs', () => {
    expect(() => divRoundHalfUp(-1, 1_000_000)).toThrow(TypeError);
    expect(() => divRoundHalfUp(1, -1)).toThrow(TypeError);
    expect(() => divRoundHalfUp(1, 0)).toThrow(TypeError);
    expect(() => divRoundHalfUp(1.5, 1_000_000)).toThrow(TypeError);
    expect(() => divRoundHalfUp(1, 1.5)).toThrow(TypeError);
    expect(() => divRoundHalfUp(Number.NaN, 1_000_000)).toThrow(TypeError);
    expect(() => divRoundHalfUp(Number.POSITIVE_INFINITY, 1_000_000)).toThrow(TypeError);
  });
});

describe('computeBaseCostCents', () => {
  it('prices the documented tiny flash bill to 0 分', () => {
    // (211*200 + 640*4 + 2*800) / 1e6 = 46_360 / 1e6 = 0.04636 → 0 分
    expect(computeBaseCostCents({ inputTokens: 211, cacheReadTokens: 640, outputTokens: 2 }, flash)).toBe(0);
  });

  it('prices 1M tokens in each bucket exactly to cents', () => {
    expect(computeBaseCostCents({ inputTokens: 1_000_000, outputTokens: 0 }, flash)).toBe(200);
    expect(computeBaseCostCents({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 }, flash)).toBe(4);
    expect(computeBaseCostCents({ inputTokens: 0, outputTokens: 1_000_000 }, flash)).toBe(800);
  });

  it('charges cache writes at the input price', () => {
    expect(
      computeBaseCostCents(
        { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 },
        flash,
      ),
    ).toBe(200);
  });

  it('ignores totalTokens (the usage total is not input + output)', () => {
    const tokens: UsageTokens = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    const withHugeTotal: UsageTokens = { ...tokens, totalTokens: 999_999_999 };
    expect(computeBaseCostCents(withHugeTotal, flash)).toBe(computeBaseCostCents(tokens, flash));
    expect(computeBaseCostCents(withHugeTotal, flash)).toBe(1_000); // 200 + 800
  });

  it('rejects negative, fractional and mistyped token/price values', () => {
    expect(() => computeBaseCostCents({ inputTokens: -1, outputTokens: 0 }, flash)).toThrow(TypeError);
    expect(() => computeBaseCostCents({ inputTokens: 1.5, outputTokens: 0 }, flash)).toThrow(TypeError);
    expect(() => computeBaseCostCents({ inputTokens: Number.NaN, outputTokens: 0 }, flash)).toThrow(TypeError);
    expect(() => computeBaseCostCents({ inputTokens: 0, outputTokens: 0, cacheReadTokens: -1 }, flash)).toThrow(
      TypeError,
    );
    expect(() => computeBaseCostCents({ inputTokens: 0, outputTokens: 0 }, { ...flash, outputPerMtokCents: -800 })).toThrow(
      TypeError,
    );
    expect(() =>
      computeBaseCostCents({ inputTokens: 0, outputTokens: 0 }, { ...flash, cacheReadPerMtokCents: 4.5 }),
    ).toThrow(TypeError);
  });
});

describe('applyMultiplier', () => {
  it('applies basis points with half-up rounding', () => {
    expect(applyMultiplier(100, 10_000)).toBe(100);
    expect(applyMultiplier(100, 5_000)).toBe(50);
    expect(applyMultiplier(100, 3_333)).toBe(33); // 100*3333/10000 = 33.33 → 33
    expect(applyMultiplier(100, 1)).toBe(0);
    expect(applyMultiplier(1, 5_000)).toBe(1); // 0.5 → 1
    expect(applyMultiplier(1, 4_999)).toBe(0);
  });

  it('keeps the two-period ratio within 1 分 of the multiplier ratio', () => {
    const full = applyMultiplier(123, 10_000); // 123
    const half = applyMultiplier(123, 5_000); // 61.5 → 62
    expect(full).toBe(123);
    expect(half).toBe(62);

    // 这是两次独立取整（先 base，再乘倍率）的可见误差：
    // 理想半价是 61.5 分，实际 62 分，只差 0.5 分（≤1 分）；
    // 金额比 123/62 ≈ 1.984 与倍率比 2 的偏差同样来自这次进位，不是计价口径错误。
    expect(Math.abs(half - 123 / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(full / half - 2)).toBeLessThanOrEqual(1);
  });

  it('rejects negative and fractional inputs', () => {
    expect(() => applyMultiplier(-1, 10_000)).toThrow(TypeError);
    expect(() => applyMultiplier(1, -1)).toThrow(TypeError);
    expect(() => applyMultiplier(1.5, 10_000)).toThrow(TypeError);
  });
});

describe('selectPrice', () => {
  const twoPeriods: readonly ModelPrice[] = [
    {
      model: 'deepseek-flash',
      inputPerMtokCents: 100,
      outputPerMtokCents: 400,
      cacheReadPerMtokCents: 2,
      effectiveFrom: '2025-09-06T00:00:00.000Z',
      note: '旧价',
    },
    {
      model: 'deepseek-flash',
      inputPerMtokCents: 200,
      outputPerMtokCents: 800,
      cacheReadPerMtokCents: 4,
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      note: '新价',
    },
  ];

  it('picks the price effective at the moment (old bills keep the old price)', () => {
    expect(selectPrice(twoPeriods, 'deepseek-flash', '2025-12-31T23:59:59.999Z')?.note).toBe('旧价');
    expect(selectPrice(twoPeriods, 'deepseek-flash', '2026-01-01T00:00:00.000Z')?.note).toBe('新价');
    expect(selectPrice(twoPeriods, 'deepseek-flash', '2026-06-01T00:00:00.000Z')?.note).toBe('新价');
  });

  it('returns undefined before the first row, for unknown models and for empty tables', () => {
    expect(selectPrice(twoPeriods, 'deepseek-flash', '2025-01-01T00:00:00.000Z')).toBeUndefined();
    expect(selectPrice(twoPeriods, 'deepseek-v4-pro', '2026-06-01T00:00:00.000Z')).toBeUndefined();
    expect(selectPrice([], 'deepseek-flash', '2026-06-01T00:00:00.000Z')).toBeUndefined();
  });

  it('rejects an unparsable timestamp', () => {
    expect(() => selectPrice(twoPeriods, 'deepseek-flash', 'not-a-date')).toThrow(TypeError);
  });
});

describe('normalizeModelName', () => {
  it('trims and takes the last path segment', () => {
    expect(normalizeModelName('deepseek-account/deepseek-flash')).toBe('deepseek-flash');
    expect(normalizeModelName('  deepseek-account/deepseek-flash  ')).toBe('deepseek-flash');
    expect(normalizeModelName('deepseek-flash')).toBe('deepseek-flash');
    expect(normalizeModelName('a/b/c')).toBe('c');
    expect(normalizeModelName(' deepseek-account / deepseek-flash ')).toBe('deepseek-flash');
    expect(normalizeModelName('')).toBe('');
  });
});

describe('micro-cent ledger amounts', () => {
  it('keeps sub-cent usage instead of rounding every record to 0 分', () => {
    const tokens = { inputTokens: 211, cacheReadTokens: 640, outputTokens: 2 };
    expect(computeBaseCostMicros(tokens, flash)).toBe(46_360);
    expect(microsToCents(computeBaseCostMicros(tokens, flash))).toBe(0);
    // 聚合先加微-分再取整一次：1000 条同样的 step 合计 46_360_000 微-分 = 46 分，
    // 而逐条取整后再相加会是 0 分（这就是账本必须用微-分落库的原因）。
    expect(microsToCents(computeBaseCostMicros(tokens, flash) * 1_000)).toBe(46);
  });

  it('applies the multiplier on micros with at most 1 micro-cent of error', () => {
    const base = 46_360;
    expect(applyMultiplierToMicros(base, 10_000)).toBe(base);
    expect(applyMultiplierToMicros(base, 5_000)).toBe(23_180);
    expect(applyMultiplierToMicros(base, 3_333)).toBe(15_452); // 46_360*3333/10000 = 15451.9
    expect(applyMultiplierToMicros(0, 5_000)).toBe(0);
  });

  it('rounds signed adjustment amounts symmetrically', () => {
    expect(microsToCents(-4_000_000)).toBe(-4);
    expect(microsToCents(-500_000)).toBe(-1);
    expect(microsToCents(-499_999)).toBe(0);
    expect(() => microsToCents(-1.5)).toThrow(TypeError);
  });

  it('agrees with computeBaseCostCents when no multiplier is applied', () => {    const samples: UsageTokens[] = [
      { inputTokens: 211, cacheReadTokens: 640, outputTokens: 2 },
      { inputTokens: 1_000_000, outputTokens: 0 },
      { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 },
      { inputTokens: 0, outputTokens: 1_000_000 },
    ];
    for (const sample of samples) {
      expect(microsToCents(computeBaseCostMicros(sample, flash))).toBe(computeBaseCostCents(sample, flash));
    }
  });

  it('keeps the two time-slot amount ratio equal to the multiplier ratio', () => {
    // 同一模型、同一 token 量：高峰 10000bp vs 谷时 5000bp。
    const tokens = { inputTokens: 2_000_000, outputTokens: 1_000_000, cacheReadTokens: 4_000_000 };
    const baseMicros = computeBaseCostMicros(tokens, flash);
    const peakMicros = applyMultiplierToMicros(baseMicros, 10_000);
    const valleyMicros = applyMultiplierToMicros(baseMicros, 5_000);
    expect(peakMicros).toBe(valleyMicros * 2);
    expect(microsToCents(peakMicros)).toBe(microsToCents(baseMicros));
    expect(microsToCents(valleyMicros)).toBe(microsToCents(peakMicros) / 2);
  });
});

describe('DEFAULT_MODEL_PRICES', () => {
  it('is unique by model + effectiveFrom', () => {
    const keys = DEFAULT_MODEL_PRICES.map((price) => `${price.model}@${price.effectiveFrom}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('has non-negative integer prices and parsable effectiveFrom', () => {
    for (const price of DEFAULT_MODEL_PRICES) {
      expect(price.model.trim()).not.toBe('');
      expect(Number.isSafeInteger(price.inputPerMtokCents)).toBe(true);
      expect(Number.isSafeInteger(price.outputPerMtokCents)).toBe(true);
      expect(Number.isSafeInteger(price.cacheReadPerMtokCents)).toBe(true);
      expect(price.inputPerMtokCents).toBeGreaterThanOrEqual(0);
      expect(price.outputPerMtokCents).toBeGreaterThanOrEqual(0);
      expect(price.cacheReadPerMtokCents).toBeGreaterThanOrEqual(0);
      expect(Number.isNaN(Date.parse(price.effectiveFrom))).toBe(false);
    }
  });

  it('carries the 2026 peak prices, flash aliases and the 2025 legacy names', () => {
    expect(DEFAULT_MODEL_PRICES).toHaveLength(4);

    expect(flash.inputPerMtokCents).toBe(200);
    expect(flash.outputPerMtokCents).toBe(800);
    expect(flash.cacheReadPerMtokCents).toBe(4);
    expect(flash.effectiveFrom).toBe('2026-01-01T00:00:00.000Z');
    expect(flash.note).toContain('deepseek-v4-flash');
    expect(flash.note).toContain('deepseek-v4-flash-vision-exp');

    const pro = defaultPrice('deepseek-v4-pro');
    expect([pro.inputPerMtokCents, pro.outputPerMtokCents, pro.cacheReadPerMtokCents]).toEqual([900, 2_700, 30]);
    expect(pro.effectiveFrom).toBe('2026-01-01T00:00:00.000Z');

    const chat = defaultPrice('deepseek-chat');
    expect([chat.inputPerMtokCents, chat.outputPerMtokCents, chat.cacheReadPerMtokCents]).toEqual([200, 800, 4]);
    expect(chat.effectiveFrom).toBe('2025-09-06T00:00:00.000Z');
    expect(chat.note).toBe('旧模型名，仅供历史账');

    const reasoner = defaultPrice('deepseek-reasoner');
    expect([reasoner.inputPerMtokCents, reasoner.outputPerMtokCents, reasoner.cacheReadPerMtokCents]).toEqual([
      200, 1_600, 14,
    ]);
    expect(reasoner.effectiveFrom).toBe('2025-09-06T00:00:00.000Z');
    expect(reasoner.note).toBe('旧模型名，仅供历史账');
  });
});
