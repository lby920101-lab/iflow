import fs from 'node:fs';
import path from 'node:path';
import { SKILL_NAME_PATTERN, type SkillDetail } from '@iflow/shared';

/** 项目级技能根：DSH 本地 provider 的第一优先级项目根（rank=100）。 */
export const PROJECT_SKILLS_DIR = '.dsh/skills';
/** 用户级技能根：与 `scripts/install-skills.mjs` 写入的位置一致。 */
export const USER_SKILLS_DIR = 'skills';
/** 同步到工人工作区时记录的“由 iflow 同步进来的条目”，删除技能时只清这些名字。 */
export const SYNC_MANIFEST_NAME = '.iflow-synced-skills.json';

export interface SkillFileEntry extends SkillDetail {
  /** 文件系统条目名（目录名或扁平 .md 文件名），同步时按它复制/清理。 */
  entryName: string;
  /** 技能定义文件绝对路径（实现细节，不直接出 API）。 */
  filePath: string;
  directory: boolean;
}

export function projectSkillsRoot(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), PROJECT_SKILLS_DIR);
}

export function userSkillsRoot(dshHome: string): string {
  return path.join(path.resolve(dshHome), USER_SKILLS_DIR);
}

export function workspaceSkillsRoot(workspacePath: string): string {
  return path.join(path.resolve(workspacePath), PROJECT_SKILLS_DIR);
}

interface FrontmatterParts {
  lines: string[];
  body: string;
}

function splitFrontmatter(raw: string): FrontmatterParts | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(raw);
  if (!match) return undefined;
  return { lines: (match[1] ?? '').split(/\r?\n/u), body: raw.slice(match[0].length) };
}

function parseScalar(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (typeof parsed === 'string') return parsed;
    } catch {
      // 不是 JSON 字符串就按普通文本解析，和现有手写 SKILL.md 兼容。
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replaceAll("''", "'");
  return value;
}

function parseFieldLines(lines: readonly string[]): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of lines) {
    if (line.trim().length === 0 || line.trimStart().startsWith('#')) continue;
    const match = /^([A-Za-z0-9_-]+):(?:\s*(.*))?$/u.exec(line);
    if (!match) continue;
    fields[match[1] ?? ''] = parseScalar(match[2] ?? '');
  }
  return fields;
}

function isSkillName(value: string): boolean {
  return SKILL_NAME_PATTERN.test(value) && value.length <= 80;
}

/** 解析 SKILL.md；缺少合法 name/description 时返回 undefined（DSH 同样会忽略它）。 */
export function parseSkillDocument(raw: string): SkillDetail | undefined {
  const frontmatter = splitFrontmatter(raw);
  if (!frontmatter) return undefined;
  const fields = parseFieldLines(frontmatter.lines);
  const name = fields.name?.trim() ?? '';
  const description = fields.description?.trim() ?? '';
  if (!isSkillName(name) || description.length === 0 || description.length > 500) return undefined;
  const whenToUse = fields.whenToUse?.trim() ?? '';
  return {
    name,
    description,
    whenToUse: whenToUse.length > 0 ? whenToUse.slice(0, 500) : null,
    source: 'project',
    editable: true,
    instructions: frontmatter.body.trim(),
  };
}

function scalar(value: string): string {
  return JSON.stringify(value);
}

/**
 * 生成 SKILL.md；编辑已有项目技能时保留未知 frontmatter 字段（如
 * `disable-model-invocation`、`metadata`），只重写 name/description/whenToUse。
 */
export function renderSkillDocument(input: {
  name: string;
  description: string;
  whenToUse?: string | null;
  instructions: string;
  previous?: string;
}): string {
  const preserved: string[] = [];
  if (input.previous) {
    const frontmatter = splitFrontmatter(input.previous);
    if (frontmatter) {
      let skipping = false;
      for (const line of frontmatter.lines) {
        const keyMatch = /^([A-Za-z0-9_-]+):/u.exec(line);
        if (keyMatch) {
          skipping = ['name', 'description', 'whenToUse'].includes(keyMatch[1] ?? '');
          if (!skipping) preserved.push(line);
          continue;
        }
        if (skipping) continue;
        preserved.push(line);
      }
      // 去掉首尾空行，避免重建后 frontmatter 里堆积空行。
      while (preserved.length > 0 && preserved[0]?.trim() === '') preserved.shift();
      while (preserved.length > 0 && preserved[preserved.length - 1]?.trim() === '') preserved.pop();
    }
  }
  const lines = ['---', `name: ${input.name}`, `description: ${scalar(input.description)}`];
  if (input.whenToUse && input.whenToUse.trim().length > 0) lines.push(`whenToUse: ${scalar(input.whenToUse.trim())}`);
  lines.push(...preserved, '---', '', input.instructions.trim(), '');
  return lines.join('\n');
}

function entryKind(dirent: fs.Dirent): 'directory' | 'file' | undefined {
  if (dirent.isDirectory()) return 'directory';
  if (dirent.isFile() && dirent.name.endsWith('.md')) return 'file';
  return undefined;
}

function listEntriesInRoot(root: string): Array<{ entryName: string; filePath: string; directory: boolean }> {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
  const result: Array<{ entryName: string; filePath: string; directory: boolean }> = [];
  for (const entry of entries) {
    const kind = entryKind(entry);
    if (!kind) continue;
    const full = path.join(root, entry.name);
    if (kind === 'directory') {
      const filePath = path.join(full, 'SKILL.md');
      if (!fs.existsSync(filePath)) continue;
      result.push({ entryName: entry.name, filePath, directory: true });
    } else {
      result.push({ entryName: entry.name, filePath: full, directory: false });
    }
  }
  return result;
}

/** 扫描一个技能根下的有效技能，按 name/entryName 排序。 */
export function listSkillEntries(root: string, source: SkillDetail['source'], editable: boolean): SkillFileEntry[] {
  const entries: SkillFileEntry[] = [];
  for (const item of listEntriesInRoot(root)) {
    let raw: string;
    try {
      raw = fs.readFileSync(item.filePath, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') continue;
      throw error;
    }
    const parsed = parseSkillDocument(raw);
    if (!parsed) continue;
    entries.push({
      ...parsed,
      source,
      editable,
      entryName: item.entryName,
      filePath: item.filePath,
      directory: item.directory,
    });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name) || a.entryName.localeCompare(b.entryName));
  return entries;
}

export function findSkillEntry(root: string, name: string): SkillFileEntry | undefined {
  return listSkillEntries(root, 'project', true).find((entry) => entry.name === name);
}

/** 项目技能写入（创建走 `<name>/SKILL.md`；编辑沿用已有文件位置）。 */
export function writeSkillFile(
  root: string,
  input: { name: string; description: string; whenToUse?: string | null; instructions: string },
  previous?: SkillFileEntry,
): string {
  if (!isSkillName(input.name)) throw new Error(`非法技能名: ${input.name}`);
  const file = previous?.filePath ?? path.join(root, input.name, 'SKILL.md');
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const previousText = previous ? fs.readFileSync(previous.filePath, 'utf8') : undefined;
  const text = renderSkillDocument({ ...input, ...(previousText === undefined ? {} : { previous: previousText }) });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temp, text, 'utf8');
  fs.renameSync(temp, file);
  return file;
}

export function removeSkillEntry(entry: Pick<SkillFileEntry, 'entryName' | 'filePath' | 'directory'>): void {
  if (entry.directory) {
    // 删除整个技能包（包含 SKILL.md、references/、scripts/ 等）。
    fs.rmSync(path.dirname(entry.filePath), { recursive: true, force: true });
  } else {
    fs.rmSync(entry.filePath, { force: true });
  }
}

interface SyncManifest {
  entries: string[];
}

function readSyncManifest(file: string): string[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SyncManifest>;
    return Array.isArray(parsed.entries) ? parsed.entries.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 把项目技能同步到某个工人工作区的 `.dsh/skills`。
 *
 * 为什么需要复制：DSH 的项目根是「最近的 .git 祖先」；没有 git 的项目
 * （iflow 默认在 IFLOW_HOME/projects/<slug> 建项目）里，工人会话的 cwd 就是
 * 自己的 workspace，DSH 只会扫描 `<workspace>/.dsh/skills`。有 .git 时项目根
 * 的 `.dsh/skills` 已足够，工作区副本会被忽略（DSH 按最近项目根取目录）。
 *
 * 用 manifest 只清理自己复制过的条目，避免误删工人自己放进工作区的技能。
 */
export function syncProjectSkillsToWorkspace(
  projectRoot: string,
  workspacePath: string,
): { copied: number; removed: number } {
  if (!fs.existsSync(workspacePath)) return { copied: 0, removed: 0 };
  const sourceRoot = projectSkillsRoot(projectRoot);
  const targetRoot = workspaceSkillsRoot(workspacePath);
  const manifestFile = path.join(targetRoot, SYNC_MANIFEST_NAME);
  const previous = readSyncManifest(manifestFile);
  const sourceEntries = listEntriesInRoot(sourceRoot);
  const currentNames = new Set(sourceEntries.map((entry) => entry.entryName));
  let removed = 0;
  for (const oldName of previous) {
    if (currentNames.has(oldName)) continue;
    const target = path.join(targetRoot, oldName);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      removed += 1;
    }
  }
  if (sourceEntries.length === 0) {
    if (previous.length > 0) {
      fs.mkdirSync(targetRoot, { recursive: true });
      fs.writeFileSync(manifestFile, `${JSON.stringify({ entries: [] }, null, 2)}\n`, 'utf8');
    }
    return { copied: 0, removed };
  }
  fs.mkdirSync(targetRoot, { recursive: true });
  for (const entry of sourceEntries) {
    const target = path.join(targetRoot, entry.entryName);
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(path.join(sourceRoot, entry.entryName), target, { recursive: entry.directory });
  }
  fs.writeFileSync(
    manifestFile,
    `${JSON.stringify({ entries: sourceEntries.map((entry) => entry.entryName) }, null, 2)}\n`,
    'utf8',
  );
  return { copied: sourceEntries.length, removed };
}
