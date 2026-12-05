import { describe, expect, it } from 'vitest';
import {
  ORDER_INITIAL,
  ORDER_STEP,
  appendOrder,
  findDependencyCycle,
  midpointOrder,
  renumberedOrders,
  wouldCreateCycle,
} from '../src/board.js';

describe('稀疏 order（T5.1）', () => {
  it('第一张是 1024，追加按步长递增；连续追加 50 次不耗尽间隙', () => {
    let last: number | null = null;
    const orders: number[] = [];
    for (let index = 0; index < 50; index += 1) {
      last = appendOrder(last);
      orders.push(last);
    }
    expect(orders[0]).toBe(ORDER_INITIAL);
    expect(orders[1]).toBe(ORDER_INITIAL + ORDER_STEP);
    expect(orders[49]).toBe(ORDER_INITIAL + 49 * ORDER_STEP);
    expect(new Set(orders).size).toBe(50);
  });

  it('相邻取中点：头插可连续二分，耗尽返回 null 由调用方重排', () => {
    expect(midpointOrder(null, null)).toBe(ORDER_INITIAL);
    expect(midpointOrder(null, 1024)).toBe(512);
    expect(midpointOrder(1024, 2048)).toBe(1536);
    expect(midpointOrder(1024, 1025)).toBeNull();
    expect(midpointOrder(null, 1)).toBeNull();
    expect(midpointOrder(1024, null)).toBe(2048);
  });

  it('重排后仍是等距 1024 序列', () => {
    expect(renumberedOrders(3)).toEqual([1024, 2048, 3072]);
    expect(renumberedOrders(0)).toEqual([]);
  });
});

describe('依赖环检测（T5.2）', () => {
  it('无环图返回 null', () => {
    const graph = new Map<string, string[]>([
      ['a', ['b', 'c']],
      ['b', ['d']],
      ['c', []],
      ['d', []],
    ]);
    expect(findDependencyCycle(graph)).toBeNull();
  });

  it('自环与多跳环都能定位', () => {
    expect(findDependencyCycle(new Map([['a', ['a']]]))).toEqual(['a', 'a']);
    expect(
      findDependencyCycle(
        new Map([
          ['a', ['b']],
          ['b', ['c']],
          ['c', ['a']],
        ]),
      ),
    ).toEqual(['a', 'b', 'c', 'a']);
  });

  it('wouldCreateCycle 只看新 deps 能回到自己的路径', () => {
    const deps = new Map<string, string[]>([
      ['a', []],
      ['b', ['a']],
      ['c', ['b']],
    ]);
    const depsOf = (id: string): string[] | undefined => deps.get(id);
    // c 依赖 a：a ← b ← c，不成环
    expect(wouldCreateCycle('c', ['a'], depsOf)).toBeNull();
    // c 依赖自己
    expect(wouldCreateCycle('c', ['c'], depsOf)).toEqual(['c', 'c']);
    // 让 a 依赖 c：a → c → b → a 成环
    expect(wouldCreateCycle('a', ['c'], (id) => (id === 'a' ? [] : depsOf(id)))).toEqual(['a', 'c', 'b', 'a']);
  });
});
