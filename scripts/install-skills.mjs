/**
 * 安装 iflow 随附的 DSH skills（P14）。
 *
 * 源：仓库 `skills/<name>/SKILL.md`。
 * 目标：`<DSH_HOME>/skills/<name>/`（默认 `~/.dsh/skills`，用户级、所有会话可见）。
 *
 * 用法:
 *   node scripts/install-skills.mjs [--home <DSH_HOME>] [--force] [--json]
 *
 * 默认不覆盖已存在目录；`--force` 用于升级。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = path.join(repoRoot, 'skills');

class FriendlyError extends Error {}

function parseArgs(argv) {
  const options = {};
  const flags = new Set();
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--force' || token === '--json') {
      flags.add(token.slice(2));
      continue;
    }
    if (token === '--home') {
      options.home = argv[index + 1];
      index += 1;
      continue;
    }
    if (token.startsWith('--home=')) {
      options.home = token.slice('--home='.length);
      continue;
    }
    throw new FriendlyError(`未知参数: ${token}`);
  }
  return { options, flags };
}

function resolveHome(explicit) {
  if (explicit) return path.resolve(explicit);
  const fromEnv = process.env.DSH_HOME?.trim();
  return fromEnv ? path.resolve(fromEnv) : path.join(os.homedir(), '.dsh');
}

function readFrontmatter(file) {
  const text = fs.readFileSync(file, 'utf8');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/u.exec(text);
  if (!match) throw new FriendlyError(`${file} 缺少 frontmatter`);
  const meta = {};
  for (const line of match[1].split(/\r?\n/u)) {
    const pair = /^([a-zA-Z0-9-]+):\s*(.*)$/u.exec(line);
    if (pair) meta[pair[1]] = pair[2].trim();
  }
  return meta;
}

function main() {
  const { options, flags } = parseArgs(process.argv.slice(2));
  const home = resolveHome(options.home);
  const targetRoot = path.join(home, 'skills');
  if (!fs.existsSync(sourceRoot)) throw new FriendlyError(`skills 源目录不存在: ${sourceRoot}`);
  fs.mkdirSync(targetRoot, { recursive: true });

  const installed = [];
  for (const entry of fs.readdirSync(sourceRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) {
      throw new FriendlyError(`skill 名称不是 kebab-case: ${name}`);
    }
    const source = path.join(sourceRoot, name);
    const manifest = path.join(source, 'SKILL.md');
    if (!fs.existsSync(manifest)) throw new FriendlyError(`${name} 缺少 SKILL.md`);
    const meta = readFrontmatter(manifest);
    if (meta.name !== name) throw new FriendlyError(`${name}/SKILL.md 的 name 必须是 ${name}（实际 ${meta.name}）`);
    if (!meta.description) throw new FriendlyError(`${name}/SKILL.md 缺少 description`);

    const target = path.join(targetRoot, name);
    const existed = fs.existsSync(target);
    if (existed && !flags.has('force')) {
      installed.push({ name, action: 'skipped', target });
      continue;
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(source, target, { recursive: true });
    installed.push({ name, action: existed ? 'updated' : 'installed', target });
  }

  if (flags.has('json')) {
    process.stdout.write(`${JSON.stringify({ home, targetRoot, installed }, null, 2)}\n`);
  } else {
    process.stdout.write(`✓ skills 已同步到 ${targetRoot}\n`);
    for (const item of installed) process.stdout.write(`  - ${item.name}: ${item.action}\n`);
    process.stdout.write('新会话（或技能目录 watcher 生效后）即可通过 skill 工具加载。\n');
  }
}

try {
  main();
} catch (error) {
  process.stderr.write(`✗ install-skills 失败: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
