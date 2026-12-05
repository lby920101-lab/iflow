/**
 * 服务进程入口。
 *
 * 由插件（或 scripts/dev.mjs）以 `ELECTRON_RUN_AS_NODE=1` 启动：
 *   IFLOW_HOME=... IFLOW_PORT=0 node service/dist/main.js
 *
 * 退出码：0 正常退出；75 已有实例在跑；1 启动失败。
 */
import { ERROR_CODES, EXIT_ALREADY_RUNNING, apiError } from '@iflow/shared';
import { createLogger } from './logger.js';
import { AlreadyRunningError, startService } from './server.js';

const logger = createLogger();

async function main(): Promise<void> {
  let service: Awaited<ReturnType<typeof startService>>;
  try {
    service = await startService({ logger });
  } catch (error) {
    if (error instanceof AlreadyRunningError) {
      process.stderr.write(
        `${JSON.stringify({
          ts: new Date().toISOString(),
          level: 'error',
          ...apiError(ERROR_CODES.ALREADY_RUNNING, error.message),
          pid: error.pid,
        })}\n`,
      );
      process.exit(EXIT_ALREADY_RUNNING);
    }
    logger.error('service failed to start', { error: error instanceof Error ? error.stack ?? error.message : String(error) });
    process.exit(1);
  }

  let stopping = false;
  const stop = (signal: NodeJS.Signals): void => {
    if (stopping) return;
    stopping = true;
    logger.info('signal received, shutting down', { signal, pid: process.pid });
    void service
      .close()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        logger.error('shutdown failed', { error: String(error) });
        process.exit(1);
      });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.on('SIGHUP', stop);
}

await main();
