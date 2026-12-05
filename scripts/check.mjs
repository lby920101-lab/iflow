/**
 * 质量门：typecheck + lint + test 一条命令跑通（T0.3）。
 * 用法: node scripts/check.mjs [--skip-lint]
 */
import { localBin, run, runCapture, repoRoot } from './lib/repo.mjs';

const skipLint = process.argv.includes('--skip-lint');
const started = Date.now();
const results = [];

async function step(name, command, args) {
  const begin = Date.now();
  process.stdout.write(`\n▶ ${name}\n`);
  try {
    await run(command, args);
    results.push({ name, ok: true, ms: Date.now() - begin });
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - begin, error: String(error.message ?? error) });
  }
}

await step('typecheck (tsc -b)', process.execPath, [localBin('tsc'), '-b', '--pretty', 'false']);
if (!skipLint) await step('lint (eslint)', process.execPath, [localBin('eslint'), '--max-warnings', '0', '.']);
await step('test (vitest run)', process.execPath, [localBin('vitest'), 'run']);

const failed = results.filter((result) => !result.ok);
process.stdout.write(`\n${failed.length === 0 ? '✅' : '❌'} check ${failed.length === 0 ? 'passed' : 'failed'} in ${Date.now() - started}ms\n`);
for (const result of results) {
  process.stdout.write(`   ${result.ok ? '✓' : '✗'} ${result.name} (${result.ms}ms)\n`);
}
if (failed.length > 0) process.exit(1);

// 让 node 正常退出（避免残留 timer / 子进程句柄）
const leftovers = await runCapture(process.execPath, ['-e', 'process.exit(0)'], { cwd: repoRoot });
void leftovers;
