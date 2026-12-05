/**
 * 质量门：构建（tsc + shared bundle）+ lint + test 一条命令跑通（P7 起含打包）。
 * 用法: node scripts/check.mjs [--skip-lint]
 */
import { buildAll } from './build.mjs';
import { localBin, run, runCapture, repoRoot } from './lib/repo.mjs';

const skipLint = process.argv.includes('--skip-lint');
const started = Date.now();
const results = [];

async function step(name, fn) {
  const begin = Date.now();
  process.stdout.write(`\n▶ ${name}\n`);
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - begin });
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - begin, error: String(error?.message ?? error) });
  }
}

await step('build (tsc -b + shared bundle)', buildAll);
if (!skipLint) {
  await step('lint (eslint)', () => run(process.execPath, [localBin('eslint'), '--max-warnings', '0', '.']));
}
await step('test (vitest run)', () => run(process.execPath, [localBin('vitest'), 'run']));

const failed = results.filter((result) => !result.ok);
process.stdout.write(`\n${failed.length === 0 ? '✅' : '❌'} check ${failed.length === 0 ? 'passed' : 'failed'} in ${Date.now() - started}ms\n`);
for (const result of results) {
  process.stdout.write(`   ${result.ok ? '✓' : '✗'} ${result.name} (${result.ms}ms)\n`);
  if (!result.ok && result.error) process.stdout.write(`     ${result.error}\n`);
}
if (failed.length > 0) process.exit(1);

// 让 node 正常退出（避免残留 timer / 子进程句柄）
const leftovers = await runCapture(process.execPath, ['-e', 'process.exit(0)'], { cwd: repoRoot });
void leftovers;
