import type { DatabaseSync } from 'node:sqlite';

/**
 * 事务回调里出现 Promise 时拒绝执行：`node:sqlite` 是同步 API，
 * 跨 `await` 持有事务会把「读-判-写」拆到多个事件循环轮次，
 * 让 BEGIN IMMEDIATE 的串行化保证失效（overall.md §3.6）。
 */
export class AsyncTransactionError extends Error {
  constructor() {
    super('withTransaction 回调必须是同步的：不要在事务里 await');
    this.name = 'AsyncTransactionError';
  }
}

const savepointPrefix = 'iflow_sp';
const depths = new WeakMap<DatabaseSync, number>();
let savepointCounter = 0;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

/**
 * 是否已处于事务中。优先用 `DatabaseSync.isTransaction`（Node ≥22.13/24），
 * 老运行时回落到本地深度计数；两层都兼容，避免嵌套时误发 `BEGIN`。
 */
function inTransaction(db: DatabaseSync, depth: number): boolean {
  const flag = (db as { isTransaction?: unknown }).isTransaction;
  return typeof flag === 'boolean' ? flag : depth > 0;
}

/**
 * 统一事务助手：外层 `BEGIN IMMEDIATE`，嵌套用 SAVEPOINT。
 *
 * 为什么是 IMMEDIATE：调度 claim、频道超限、预算扣减都是「读-判-写」，
 * 先用写锁把并发窗口关掉，避免 DEFERRED 在升级写锁时拿到 SQLITE_BUSY。
 * 回调必须同步；失败回滚（嵌套只回滚到 savepoint）后原样抛出。
 */
export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  const depth = depths.get(db) ?? 0;
  const nested = inTransaction(db, depth);
  const savepoint = nested ? `${savepointPrefix}_${(savepointCounter += 1)}` : undefined;

  if (savepoint) db.exec(`SAVEPOINT ${savepoint}`);
  else db.exec('BEGIN IMMEDIATE');
  depths.set(db, depth + 1);

  try {
    const result = fn();
    if (isThenable(result)) throw new AsyncTransactionError();
    if (savepoint) db.exec(`RELEASE ${savepoint}`);
    else db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      if (savepoint) {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      } else {
        db.exec('ROLLBACK');
      }
    } catch {
      // 回滚失败时保留原始错误；连接状态由调用方/进程退出兜底。
    }
    throw error;
  } finally {
    if (depth === 0) depths.delete(db);
    else depths.set(db, depth);
  }
}
