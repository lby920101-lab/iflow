/**
 * P4 账本：金额折算纯函数（整数「分」，固定四舍五入）。
 *
 * 口径：
 * - 金额一律为整数「分」`cost_cents`；单价表单位是「分 / 百万 tokens」。
 * - DSH usage 的 `totalTokens` = input + output + cacheRead + cacheWrite，
 *   是总量字段，**不能**当 input + output 用；本文件从不读取它计价。
 * - DeepSeek：未命中缓存的输入与缓存写入都按 input 单价；缓存命中按
 *   cache-read 单价；输出按 output 单价。
 * - 单价表带 `effectiveFrom`；旧账按发生时刻选当时生效的价，旧账不改写。
 *
 * 取整规则（固定）：
 * 1. `base = divRoundHalfUp((input + cacheWrite) * inputPerMtokCents
 *    + cacheRead * cacheReadPerMtokCents + output * outputPerMtokCents, 1_000_000)`。
 * 2. `applyMultiplier(base, bp) = divRoundHalfUp(base * bp, 10_000)`（10000bp = 1.0）。
 * 3. 先算 base，再乘倍率：倍率只作用于 base，不回到 token 重新计价。同一模型
 *    两时段在 base 相同时金额比等于倍率比；但两次独立取整会带来最多约 1 分的
 *    可见误差（测试里 123 分、5000bp → 62 分即 61.5 分的 half-up 进位）。
 * 4. 所有数值输入必须是非负安全整数；负数、NaN、Infinity、小数、除零都直接
 *    throw TypeError，避免静默错账。
 */

/** 一行模型单价；金额单位为「分 / 百万 tokens」。 */
export interface ModelPrice {
  model: string;
  inputPerMtokCents: number; // 缓存未命中输入，分/百万 tokens
  outputPerMtokCents: number;
  cacheReadPerMtokCents: number; // 缓存命中
  effectiveFrom: string; // ISO-8601
  note?: string;
}

/** DSH 一次调用的 usage（token 数均为整数）。 */
export interface UsageTokens {
  /** 未命中缓存的输入 tokens。 */
  inputTokens: number;
  outputTokens: number;
  /** 命中缓存的输入 tokens；缺省按 0。 */
  cacheReadTokens?: number;
  /** 缓存写入 tokens；缺省按 0，按 input 单价计费。 */
  cacheWriteTokens?: number;
  /**
   * usage 的总量字段（input + output + cacheRead + cacheWrite）。
   * 仅作展示/校验用，**不参与**计价，不能当 input + output 用。
   */
  totalTokens?: number;
}

const TOKENS_PER_MTOK = 1_000_000;
const BASIS_POINTS_PER_UNIT = 10_000;

/**
 * 校验非负安全整数；非法输入直接 throw TypeError。
 * 用「安全整数」而非仅整数，避免超过 2^53-1 后精度丢失造成静默错账。
 */
function assertNonNegativeSafeInteger(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${name} 必须是非负安全整数，收到: ${String(value)}`);
  }
  return value;
}

/** 可选 token 字段：undefined 视为 0，出现时同样校验。 */
function optionalTokens(value: number | undefined, name: string): number {
  return value === undefined ? 0 : assertNonNegativeSafeInteger(value, name);
}

/**
 * 非负整数除法 + 四舍五入（half-up：+0.5 向下取整）。
 *
 * 用商与余数判断，避免 `Math.floor(n / d + 0.5)` 的浮点误差：
 * `2 * remainder >= denominator` 时进位。
 */
export function divRoundHalfUp(numerator: number, denominator: number): number {
  assertNonNegativeSafeInteger(numerator, 'numerator');
  assertNonNegativeSafeInteger(denominator, 'denominator');
  if (denominator === 0) {
    throw new TypeError('denominator 不能为 0');
  }
  const quotient = Math.floor(numerator / denominator);
  const remainder = numerator % denominator;
  return remainder * 2 >= denominator ? quotient + 1 : quotient;
}

/**
 * 按单价表把 usage 折算成基础成本（分），不含时段倍率。
 *
 * 公式固定为：
 * `(input + cacheWrite) * input + cacheRead * cacheRead + output * output`，
 * 再除以 1_000_000 后 half-up 取整到分。
 * `totalTokens` 即使传入也不参与计算。
 */
export function computeBaseCostCents(tokens: UsageTokens, price: ModelPrice): number {
  const inputTokens = assertNonNegativeSafeInteger(tokens.inputTokens, 'tokens.inputTokens');
  const outputTokens = assertNonNegativeSafeInteger(tokens.outputTokens, 'tokens.outputTokens');
  const cacheReadTokens = optionalTokens(tokens.cacheReadTokens, 'tokens.cacheReadTokens');
  const cacheWriteTokens = optionalTokens(tokens.cacheWriteTokens, 'tokens.cacheWriteTokens');
  // 只校验形状，不计价：totalTokens 是总量，不是 input + output。
  if (tokens.totalTokens !== undefined) {
    assertNonNegativeSafeInteger(tokens.totalTokens, 'tokens.totalTokens');
  }

  const inputPerMtokCents = assertNonNegativeSafeInteger(price.inputPerMtokCents, 'price.inputPerMtokCents');
  const outputPerMtokCents = assertNonNegativeSafeInteger(price.outputPerMtokCents, 'price.outputPerMtokCents');
  const cacheReadPerMtokCents = assertNonNegativeSafeInteger(
    price.cacheReadPerMtokCents,
    'price.cacheReadPerMtokCents',
  );

  const numerator =
    (inputTokens + cacheWriteTokens) * inputPerMtokCents +
    cacheReadTokens * cacheReadPerMtokCents +
    outputTokens * outputPerMtokCents;

  return divRoundHalfUp(numerator, TOKENS_PER_MTOK);
}

/**
 * 应用时段/渠道倍率（bp，10000bp = 1.0）。
 *
 * 与 base 的取整相互独立：`divRoundHalfUp(base * bp, 10_000)`。
 */
export function applyMultiplier(baseCostCents: number, multiplierBp: number): number {
  const base = assertNonNegativeSafeInteger(baseCostCents, 'baseCostCents');
  const bp = assertNonNegativeSafeInteger(multiplierBp, 'multiplierBp');
  return divRoundHalfUp(base * bp, BASIS_POINTS_PER_UNIT);
}

/**
 * 基础成本的**微-分**表示（1 微-分 = 1e-6 分），即计价分子本身。
 *
 * 为什么账本需要比「分」更细的单位：单条 usage 常远小于 1 分
 * （211 输入 + 640 命中 + 2 输出 ≈ 46_360 微-分 = 0.046 分）。
 * 若逐条 half-up 到分，绝大多数记录会变成 0 分，汇总就系统性少算。
 * 账本因此按 `cost_micros` 落库（仍为整数），对外金额列 `cost_cents`
 * 由它一次取整；聚合也先加 `cost_micros` 再取整一次。
 *
 * 单位：分子 = Σ tokens × (分/百万 tokens)，即 1e-6 分。
 */
export function computeBaseCostMicros(tokens: UsageTokens, price: ModelPrice): number {
  const inputTokens = assertNonNegativeSafeInteger(tokens.inputTokens, 'tokens.inputTokens');
  const outputTokens = assertNonNegativeSafeInteger(tokens.outputTokens, 'tokens.outputTokens');
  const cacheReadTokens = optionalTokens(tokens.cacheReadTokens, 'tokens.cacheReadTokens');
  const cacheWriteTokens = optionalTokens(tokens.cacheWriteTokens, 'tokens.cacheWriteTokens');
  if (tokens.totalTokens !== undefined) {
    assertNonNegativeSafeInteger(tokens.totalTokens, 'tokens.totalTokens');
  }
  const inputPerMtokCents = assertNonNegativeSafeInteger(price.inputPerMtokCents, 'price.inputPerMtokCents');
  const outputPerMtokCents = assertNonNegativeSafeInteger(price.outputPerMtokCents, 'price.outputPerMtokCents');
  const cacheReadPerMtokCents = assertNonNegativeSafeInteger(
    price.cacheReadPerMtokCents,
    'price.cacheReadPerMtokCents',
  );
  return (
    (inputTokens + cacheWriteTokens) * inputPerMtokCents +
    cacheReadTokens * cacheReadPerMtokCents +
    outputTokens * outputPerMtokCents
  );
}

/** 倍率作用在微-分上：`half-up(micros × bp / 10000)`，误差小于 1 微-分。 */
export function applyMultiplierToMicros(costMicros: number, multiplierBp: number): number {
  const micros = assertNonNegativeSafeInteger(costMicros, 'costMicros');
  const bp = assertNonNegativeSafeInteger(multiplierBp, 'multiplierBp');
  return divRoundHalfUp(micros * bp, BASIS_POINTS_PER_UNIT);
}

/** 微-分 → 分（half-up，支持负数调账：按绝对值取整后补符号）。 */
export function microsToCents(costMicros: number): number {
  if (typeof costMicros !== 'number' || !Number.isSafeInteger(costMicros)) {
    throw new TypeError(`costMicros 必须是安全整数，收到: ${String(costMicros)}`);
  }
  if (costMicros === 0) return 0;
  const sign = costMicros < 0 ? -1 : 1;
  const rounded = sign * divRoundHalfUp(Math.abs(costMicros), TOKENS_PER_MTOK);
  // 归一化 -0，避免 `Object.is(-0, 0) === false` 造成的展示/测试歧义。
  return rounded === 0 ? 0 : rounded;
}

/**
 * 选价：`effectiveFrom <= atIso` 的最新一行；无匹配返回 undefined。
 *
 * `model` 按精确名匹配，调用方应先用 `normalizeModelName` 归一化。
 * 相同 `effectiveFrom` 的多行保留先出现的一行（DEFAULT 表保证 model+effectiveFrom 唯一）。
 * `atIso` 或匹配行的 `effectiveFrom` 不是合法时刻时 throw TypeError。
 */
export function selectPrice(
  prices: readonly ModelPrice[],
  model: string,
  atIso: string,
): ModelPrice | undefined {
  const at = Date.parse(atIso);
  if (Number.isNaN(at)) {
    throw new TypeError(`atIso 不是合法的 ISO-8601 时刻: ${atIso}`);
  }

  let selected: ModelPrice | undefined;
  let selectedAt = Number.NEGATIVE_INFINITY;
  for (const price of prices) {
    if (price.model !== model) continue;
    const effectiveAt = Date.parse(price.effectiveFrom);
    if (Number.isNaN(effectiveAt)) {
      throw new TypeError(`price.effectiveFrom 不是合法的 ISO-8601 时刻: ${price.effectiveFrom}`);
    }
    if (effectiveAt <= at && effectiveAt > selectedAt) {
      selected = price;
      selectedAt = effectiveAt;
    }
  }
  return selected;
}

const PEAK_NOTE = '高峰价（分/百万 tokens）；谷时由 price_window 乘 5000bp。';
const LEGACY_NOTE = '旧模型名，仅供历史账';

/**
 * DeepSeek 2026 官方默认价（高峰价，分/百万 tokens）。
 *
 * `deepseek-v4-flash`、`deepseek-v4-flash-vision-exp` 与 `deepseek-flash` 同价（见 note）。
 * 旧模型名 `deepseek-chat` / `deepseek-reasoner` 按 2025 年 V3.1 价格保留，仅供历史账。
 * 必须按 model + effectiveFrom 唯一。
 */
export const DEFAULT_MODEL_PRICES: readonly ModelPrice[] = [
  {
    model: 'deepseek-flash',
    inputPerMtokCents: 200,
    outputPerMtokCents: 800,
    cacheReadPerMtokCents: 4,
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    note: `别名 deepseek-v4-flash、deepseek-v4-flash-vision-exp 同价；${PEAK_NOTE}`,
  },
  {
    model: 'deepseek-v4-pro',
    inputPerMtokCents: 900,
    outputPerMtokCents: 2_700,
    cacheReadPerMtokCents: 30,
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    note: PEAK_NOTE,
  },
  {
    model: 'deepseek-chat',
    inputPerMtokCents: 200,
    outputPerMtokCents: 800,
    cacheReadPerMtokCents: 4,
    effectiveFrom: '2025-09-06T00:00:00.000Z',
    note: LEGACY_NOTE,
  },
  {
    model: 'deepseek-reasoner',
    inputPerMtokCents: 200,
    outputPerMtokCents: 1_600,
    cacheReadPerMtokCents: 14,
    effectiveFrom: '2025-09-06T00:00:00.000Z',
    note: LEGACY_NOTE,
  },
];

/**
 * 模型名归一化：去首尾空白，取最后一个 `/` 之后的部分。
 * 例：`deepseek-account/deepseek-flash` → `deepseek-flash`。
 */
export function normalizeModelName(raw: string): string {
  const trimmed = raw.trim();
  const slash = trimmed.lastIndexOf('/');
  return (slash === -1 ? trimmed : trimmed.slice(slash + 1)).trim();
}
