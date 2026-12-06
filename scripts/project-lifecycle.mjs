#!/usr/bin/env node
/**
 * iflow 项目生命周期自动化：start / audit / close。
 *
 * 设计原则：
 * - 默认只读（audit / 不加 --apply 的 start/close）；
 * - close 只有在「所有卡片 done」时才允许改状态，绝不静默把 open 卡当完成；
 * - 频道归档、wiki 归档、项目归档都只发生在 --apply；
 * - 收尾页和频道通知先写，再归档频道。
 *
 * 用法：
 *   node scripts/project-lifecycle.mjs audit --slug iflow
 *   node scripts/project-lifecycle.mjs start --slug iflow --apply
 *   node scripts/project-lifecycle.mjs close --slug iflow            # 演练
 *   node scripts/project-lifecycle.mjs close --slug iflow --apply    # 执行
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const COLORS = process.stdout.isTTY
  ? { red: '\u001b[31m', green: '\u001b[32m', yellow: '\u001b[33m', dim: '\u001b[2m', reset: '\u001b[0m' }
  : { red: '', green: '', yellow: '', dim: '', reset: '' };

function usage() {
  console.log(`用法:
  node scripts/project-lifecycle.mjs audit --slug <slug> [--json]
  node scripts/project-lifecycle.mjs start --slug <slug> [--apply] [--create] [--name <name>] [--root <path>]
  node scripts/project-lifecycle.mjs close --slug <slug> [--apply] [--keep-channels] [--keep-cards] [--archive-project]
                                             [--obsolete <slug>]... [--summary <text>]

选项:
  --slug <slug>       项目 slug（默认 iflow）
  --apply             真正写服务；不加时只演练
  --create            start 时项目不存在则创建
  --name <name>       创建项目时的显示名（默认 slug）
  --root <path>       创建项目时的 rootPath（默认当前目录）
  --keep-channels     close 时不归档频道（仍写收尾页）
  --keep-cards        close 时不归档已完成卡（默认归档，完成卡从活跃看板隐藏）
  --channels <names>  close 只处理这些频道（逗号分隔；默认所有活跃频道）
  --cards <ids>       close 只要求/收尾这些卡片（逗号分隔；默认全部卡片）
  --closure-slug <s>  收尾页 slug（默认 project-closure）
  --title <title>     收尾页标题（默认 项目收尾报告）
  --phase <name>      阶段名（如 UI 开发）；只影响收尾页文案
  --archive-project   close 后同时归档项目（默认不归档）
  --obsolete <slug>   额外把指定 wiki 页视为失效（可重复）
  --summary <text>    追加到收尾页的人工摘要
  --report <file>     把审计/收尾结果写成 JSON 文件
  --json              输出 JSON（不打印人类可读摘要）
  --help              显示本帮助`);
}

function parseArgs(argv) {
  const commands = new Set(['start', 'audit', 'close']);
  const options = {
    command: 'audit',
    slug: 'iflow',
    apply: false,
    create: false,
    name: null,
    root: process.cwd(),
    keepChannels: false,
    keepCards: false,
    channels: [],
    cards: [],
    closureSlug: 'project-closure',
    title: '项目收尾报告',
    phase: '',
    archiveProject: false,
    obsolete: [],
    summary: '',
    report: null,
    json: false,
  };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('-')) {
    const command = rest.shift();
    if (!commands.has(command)) throw new Error(`未知命令: ${command}`);
    options.command = command;
  }
  while (rest.length > 0) {
    const flag = rest.shift();
    const value = () => {
      if (rest.length === 0) throw new Error(`${flag} 需要值`);
      return rest.shift();
    };
    switch (flag) {
      case '--slug': options.slug = value(); break;
      case '--apply': options.apply = true; break;
      case '--create': options.create = true; break;
      case '--name': options.name = value(); break;
      case '--root': options.root = path.resolve(value()); break;
      case '--keep-channels': options.keepChannels = true; break;
      case '--keep-cards': options.keepCards = true; break;
      case '--channels': options.channels = value().split(',').map((item) => item.trim()).filter(Boolean); break;
      case '--cards': options.cards = value().split(',').map((item) => item.trim()).filter(Boolean); break;
      case '--closure-slug': options.closureSlug = value(); break;
      case '--title': options.title = value(); break;
      case '--phase': options.phase = value(); break;
      case '--archive-project': options.archiveProject = true; break;
      case '--obsolete': options.obsolete.push(value()); break;
      case '--summary': options.summary = value(); break;
      case '--report': options.report = path.resolve(value()); break;
      case '--json': options.json = true; break;
      case '--help':
      case '-h': usage(); process.exit(0); break;
      default: throw new Error(`未知参数: ${flag}`);
    }
  }
  return options;
}

function readRuntime() {
  const file = path.join(os.homedir(), '.iflow', 'runtime.json');
  if (!fs.existsSync(file)) throw new Error(`找不到 ${file}；请确认 iflow 服务已启动`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function createClient(runtime) {
  const base = `http://127.0.0.1:${runtime.port}`;
  const headers = { authorization: `Bearer ${runtime.token}`, 'content-type': 'application/json' };
  async function request(method, route, body) {
    const response = await fetch(base + route, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    if (!response.ok) {
      const error = new Error(`${method} ${route} -> ${response.status}: ${json?.error?.message ?? text.slice(0, 200)}`);
      error.status = response.status;
      error.payload = json;
      throw error;
    }
    return json;
  }
  return {
    get: (route) => request('GET', route),
    post: (route, body) => request('POST', route, body),
    patch: (route, body) => request('PATCH', route, body),
  };
}

const projectPath = (slug) => `/v1/projects/${encodeURIComponent(slug)}`;
const boardPath = (slug, boardId) => `${projectPath(slug)}/boards/${encodeURIComponent(boardId)}`;
const wikiPath = (slug, pageId) => `${projectPath(slug)}/wiki/pages/${encodeURIComponent(pageId)}`;
const channelPath = (slug, channelId) => `${projectPath(slug)}/channels/${encodeURIComponent(channelId)}`;

async function endActiveSession(client, slug, workerId) {
  try {
    const sessions = await client.get(`${projectPath(slug)}/workers/${encodeURIComponent(workerId)}/sessions`);
    const active = (sessions.items ?? []).find((session) => session.endedAt === null);
    if (!active) return false;
    await client.post(
      `${projectPath(slug)}/workers/${encodeURIComponent(workerId)}/sessions/${encodeURIComponent(active.sessionId)}/end`,
      { exitReason: 'turn_end' },
    );
    return true;
  } catch {
    return false;
  }
}

async function getProject(client, slug) {
  try {
    return await client.get(projectPath(slug));
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

async function loadState(client, slug) {
  const project = await getProject(client, slug);
  if (!project) return { project: null, boards: [], channels: [], pages: [], humans: [] };
  const [boardList, channelList, pageList, humanList] = await Promise.all([
    client.get(`${projectPath(slug)}/boards?includeArchived=1`),
    client.get(`${projectPath(slug)}/channels?includeArchived=1`),
    client.get(`${projectPath(slug)}/wiki/pages?includeArchived=1`),
    client.get(`${projectPath(slug)}/humans`),
  ]);
  const boards = [];
  for (const board of boardList.items ?? []) {
    const detail = await client.get(boardPath(slug, board.id));
    boards.push({
      ...(detail.board ?? board),
      columns: detail.columns ?? [],
      cards: detail.cards ?? [],
      activity: detail.activity ?? [],
    });
  }
  return {
    project,
    boards,
    channels: channelList.items ?? [],
    pages: pageList.items ?? [],
    humans: humanList.items ?? [],
  };
}

function doneColumnOf(board) {
  return (board.columns ?? []).find((column) => column.name === '已完成') ?? null;
}

function cardLocation(board, card) {
  const column = (board.columns ?? []).find((item) => item.id === card.columnId);
  return column?.name ?? card.columnId;
}

function wikiIsObsolete(page, body, explicit) {
  if (explicit.has(page.slug)) return '显式指定';
  const tags = (page.tags ?? []).map((tag) => String(tag).toLowerCase());
  if (tags.some((tag) => ['obsolete', 'deprecated', 'superseded', '废弃'].includes(tag))) return 'tag 标记';
  if (/^\[(废弃|失效|obsolete|deprecated|superseded)\]/iu.test(page.title)) return '标题标记';
  const front = body.slice(0, 800);
  if (/^---[\s\S]*?\bstatus\s*:\s*(obsolete|deprecated|superseded)\b/imu.test(front)) return 'frontmatter status';
  return null;
}

function analyze(state, options) {
  const boards = [];
  const openCards = [];
  const misplacedDone = [];
  const doneCards = [];
  const cardScope = new Set(options.cards);
  const foundCardIds = new Set();
  for (const board of state.boards) {
    const done = doneColumnOf(board);
    const allCards = board.cards ?? [];
    const cards = cardScope.size === 0 ? allCards : allCards.filter((card) => cardScope.has(card.id));
    for (const card of cards) foundCardIds.add(card.id);
    if (cardScope.size > 0 && cards.length === 0) continue;
    const open = cards.filter((card) => card.status !== 'done' && !card.archivedAt);
    const misplaced = done
      ? cards.filter((card) => card.status === 'done' && !card.archivedAt && card.columnId !== done.id)
      : [];
    boards.push({
      id: board.id,
      name: board.name,
      columns: (board.columns ?? []).map((column) => ({ id: column.id, name: column.name })),
      doneColumn: done ? { id: done.id, name: done.name } : null,
      total: cards.filter((card) => !card.archivedAt).length,
      done: cards.filter((card) => card.status === 'done' && !card.archivedAt).length,
      open: open.length,
      misplacedDone: misplaced.length,
      cards: cards.map((card) => ({
        id: card.id,
        title: card.title,
        status: card.status,
        column: cardLocation(board, card),
        assignee: card.assignee,
        deps: card.deps ?? [],
        rev: card.rev,
      })),
    });
    for (const card of open) {
      openCards.push({ id: card.id, title: card.title, board: board.name, column: cardLocation(board, card), rev: card.rev });
    }
    for (const card of misplaced) {
      misplacedDone.push({ id: card.id, title: card.title, board: board.name, from: cardLocation(board, card), rev: card.rev });
    }
    for (const card of cards) {
      if (card.status === 'done' && !card.archivedAt) {
        doneCards.push({ id: card.id, title: card.title, boardId: board.id, board: board.name, column: cardLocation(board, card), rev: card.rev, assignee: card.assignee ?? null });
      }
    }
  }
  const missingCards = cardScope.size > 0 ? [...cardScope].filter((id) => !foundCardIds.has(id)) : [];
  const activeChannels = state.channels.filter((channel) => channel.status !== 'archived');
  const archivedChannels = state.channels.filter((channel) => channel.status === 'archived');
  const activePages = state.pages.filter((page) => !page.archivedAt);
  const explicit = new Set(options.obsolete);
  return {
    project: state.project,
    scope: {
      phase: options.phase || '',
      cardIds: [...cardScope],
      missingCards,
      channelNames: options.channels,
      closureSlug: options.closureSlug,
    },
    boards,
    openCards,
    misplacedDone,
    doneCards,
    channels: {
      active: activeChannels.map((channel) => ({ id: channel.id, name: channel.name, msgCount: channel.msgCount })),
      archived: archivedChannels.map((channel) => ({ id: channel.id, name: channel.name })),
    },
    wiki: {
      active: activePages.length,
      archived: state.pages.length - activePages.length,
      pages: state.pages,
    },
    explicit,
    closeReady: missingCards.length === 0 && openCards.length === 0 && boards.every((board) => board.doneColumn !== null),
  };
}

async function detectObsolete(client, slug, state, options) {
  const explicit = new Set(options.obsolete);
  const candidates = [];
  for (const page of state.pages) {
    if (page.archivedAt) continue;
    const detail = await client.get(wikiPath(slug, page.id));
    const reason = wikiIsObsolete(page, detail.revision?.bodyMd ?? '', explicit);
    if (reason) {
      candidates.push({
        id: page.id,
        slug: page.slug,
        title: page.title,
        rev: page.currentRev,
        reason,
      });
    }
  }
  return candidates;
}

function markdownTable(rows) {
  return [
    '| 卡片 | 状态 | 列 |',
    '| :--- | :--- | :--- |',
    ...rows.map((row) => `| ${row.title.replaceAll('|', '\\|')} | ${row.status} | ${row.column} |`),
  ].join('\n');
}

function buildClosureBody(analysis, obsolete, channelSummary, options) {
  const date = new Date().toISOString().slice(0, 10);
  const phaseLabel = options.phase ? `${options.phase} 阶段` : '项目';
  const lines = [
    `# ${options.title}（${date}）`,
    '',
    options.phase
      ? `> 状态：**${phaseLabel}收尾**；完成卡已归档（archived=true），项目本身仍 \`active\`，未归档。`
      : '> 状态：已收尾。看板任务全部完成并归档；频道与失效 wiki 页已归档；历史仍可检索。',
    '',
  ];
  if (options.cards.length) {
    lines.push('## 范围', '', `- 卡片：${options.cards.length} 张（${options.cards.join('、')}）`);
    if (options.channels.length) lines.push(`- 频道：${options.channels.map((name) => '#' + name).join('、')}`);
    lines.push('');
  }
  lines.push('## 看板', '');
  for (const board of analysis.boards) {
    lines.push(`- **${board.name}**：${board.done}/${board.total} 完成，${board.open} 未完成，${board.misplacedDone} 张 done 卡在非完成列`);
    lines.push('');
    lines.push(markdownTable(board.cards.filter((card) => card.status === 'done')));
    lines.push('');
  }
  if (!options.keepCards && analysis.doneCards.length) {
    lines.push(`- 完成卡归档：**${analysis.doneCards.length}** 张已置 \`archived=true\`，从活跃看板隐藏；收尾页仍保留完整清单。`);
    lines.push('');
  }
  lines.push('## 频道', '');
  if (channelSummary.length === 0) lines.push('- 未处理频道');
  for (const channel of channelSummary) {
    lines.push(`- #${channel.name}：${channel.status === 'archived' ? '已归档' : '保持 active'}`);
  }
  lines.push('', '## Wiki', '');
  if (obsolete.length === 0) lines.push('- 无失效页需要归档');
  for (const page of obsolete) lines.push(`- [[${page.slug}]]（${page.title}）已归档：${page.reason}`);
  lines.push('', '## 流程', '');
  lines.push('- 开工：`node scripts/project-lifecycle.mjs start --slug ' + analysis.project.slug + ' --apply`');
  lines.push('- 收尾：`node scripts/project-lifecycle.mjs close --slug ' + analysis.project.slug + ' --apply`');
  if (options.summary) lines.push('', '## 人工摘要', '', options.summary);
  return lines.join('\n');
}

async function start(client, options) {
  const actions = [];
  let project = await getProject(client, options.slug);
  if (!project) {
    if (!options.create) throw new Error(`项目 ${options.slug} 不存在；加 --create 才创建`);
    actions.push({ action: 'create-project', slug: options.slug, name: options.name ?? options.slug, rootPath: options.root });
    if (options.apply) {
      project = await client.post('/v1/projects', {
        slug: options.slug,
        name: options.name ?? options.slug,
        rootPath: options.root,
      });
    } else {
      project = { slug: options.slug, name: options.name ?? options.slug, rootPath: options.root };
    }
  }
  const state = await loadState(client, options.slug);
  let board = state.boards.find((item) => !item.archivedAt) ?? null;
  const requiredColumns = ['待办', '进行中', '待评审', '已完成'];
  if (!board) {
    actions.push({ action: 'create-board', name: '主看板', columns: requiredColumns });
    if (options.apply) {
      board = await client.post(`${projectPath(options.slug)}/boards`, {
        name: '主看板',
        columns: requiredColumns.map((name) => ({ name })),
      });
    }
  } else {
    const existing = new Set((board.columns ?? []).map((column) => column.name));
    for (const name of requiredColumns) {
      if (existing.has(name)) continue;
      actions.push({ action: 'add-board-column', boardId: board.id, name });
      if (options.apply) {
        await client.post(`${boardPath(options.slug, board.id)}/columns`, { name });
      }
    }
  }
  let general = state.channels.find((channel) => channel.name === 'general');
  if (!general) {
    actions.push({ action: 'create-channel', name: 'general' });
    if (options.apply) {
      general = await client.post(`${projectPath(options.slug)}/channels`, {
        name: 'general',
        topic: '项目默认协作频道',
        createdBy: 'user',
        msgLimit: 500,
      });
    }
  }
  const indexExists = state.pages.some((page) => page.slug === 'project-index' && !page.archivedAt);
  if (!indexExists) {
    actions.push({ action: 'create-wiki-index', slug: 'project-index' });
    if (options.apply) {
      const boardName = board?.name ?? '主看板';
      const body = [
        '# 项目索引',
        '',
        `> 由 project-lifecycle start 自动创建（${new Date().toISOString().slice(0, 10)}）。`,
        '',
        '## 看板',
        `- ${boardName}`,
        '',
        '## 频道',
        '- #general',
        '',
        '## Wiki',
        '- `project-index`（本页）',
        '- 阶段/项目收尾页（如 `ui-dev-closure`、`project-closure`）',
        '',
        '## 生命周期',
        '- 开工：`node scripts/project-lifecycle.mjs start --slug ' + options.slug + ' --apply`',
        '- 审计：`node scripts/project-lifecycle.mjs audit --slug ' + options.slug + '`',
        '- 收尾：`node scripts/project-lifecycle.mjs close --slug ' + options.slug + ' --apply`',
      ].join('\n');
      await client.post(`${projectPath(options.slug)}/wiki/pages`, {
        title: '项目索引',
        slug: 'project-index',
        bodyMd: body,
        tags: ['index', 'lifecycle'],
        author: 'lifecycle',
        note: 'project-lifecycle start',
      });
    }
  }
  return { command: 'start', project, board, general, actions, applied: options.apply };
}

async function close(client, options) {
  const state = await loadState(client, options.slug);
  if (!state.project) throw new Error(`项目 ${options.slug} 不存在`);
  const analysis = analyze(state, options);
  const obsolete = await detectObsolete(client, options.slug, state, options);
  const missingChannels = options.channels.filter((name) => !state.channels.some((channel) => channel.name === name));
  if (missingChannels.length) throw new Error(`频道不存在: ${missingChannels.join(', ')}`);
  const requestedChannels = options.channels.length
    ? state.channels.filter((channel) => options.channels.includes(channel.name))
    : state.channels.filter((channel) => channel.status !== 'archived');
  const archiveChannels = options.keepChannels ? [] : requestedChannels.filter((channel) => channel.status !== 'archived');
  const archiveDoneCards = options.keepCards ? [] : analysis.doneCards;
  const channelSummary = requestedChannels.map((channel) => ({
    name: channel.name,
    status: channel.status === 'archived' || archiveChannels.some((item) => item.id === channel.id) ? 'archived' : 'active',
  }));
  const closurePage = state.pages.find((page) => page.slug === options.closureSlug);
  const actions = [
    ...analysis.misplacedDone.map((card) => ({ action: 'move-card-to-done', cardId: card.id, title: card.title })),
    ...archiveDoneCards.map((card) => ({ action: 'archive-card', cardId: card.id, title: card.title, board: card.board })),
    ...obsolete.map((page) => ({ action: 'archive-wiki', slug: page.slug, reason: page.reason })),
    { action: closurePage ? 'update-wiki' : 'create-wiki', slug: options.closureSlug },
    ...archiveChannels.map((channel) => ({ action: 'post-and-archive-channel', name: channel.name })),
    ...channelSummary.filter((channel) => channel.status === 'archived' && !archiveChannels.some((item) => item.name === channel.name)).map((channel) => ({ action: 'keep-archived-channel', name: channel.name })),
    ...(options.archiveProject ? [{ action: 'archive-project', slug: options.slug }] : []),
  ];
  if (!analysis.closeReady && options.apply) {
    const blockers = analysis.openCards.map((card) => `${card.id} ${card.title}（${card.column}）`);
    const missing = analysis.scope.missingCards.length ? `；找不到卡片: ${analysis.scope.missingCards.join(', ')}` : '';
    throw new Error(`看板仍有 ${analysis.openCards.length} 张未完成卡，close 已拒绝${missing}：\n- ${blockers.join('\n- ')}`);
  }
  if (!options.apply) {
    return { command: 'close', applied: false, closeReady: analysis.closeReady, analysis, obsolete, actions };
  }

  // 1) done 卡归位。
  const movedRevs = new Map();
  for (const card of analysis.misplacedDone) {
    const board = state.boards.find((item) => (item.cards ?? []).some((itemCard) => itemCard.id === card.id));
    const done = board ? doneColumnOf(board) : null;
    if (!board || !done) continue;
    const moved = await client.post(`${boardPath(options.slug, board.id)}/cards/${encodeURIComponent(card.id)}/move`, {
      rev: card.rev,
      columnId: done.id,
      actor: 'lifecycle',
    });
    if (moved && typeof moved.rev === 'number') movedRevs.set(card.id, moved.rev);
  }

  // 2) 完成卡归档：收尾后活跃看板不再堆 done 卡；归档卡仍可在审计/收尾页追溯。
  const archivedCards = [];
  const failures = [];
  for (const card of archiveDoneCards) {
    try {
      await client.post(`${boardPath(options.slug, card.boardId)}/cards/${encodeURIComponent(card.id)}/archive`, {
        rev: movedRevs.get(card.id) ?? card.rev,
        actor: 'lifecycle',
      });
      archivedCards.push(card);
    } catch (error) {
      failures.push(`归档卡 ${card.id} 失败: ${error.message}`);
    }
  }

  // 3) 失效 wiki 归档。
  for (const page of obsolete) {
    await client.post(`${wikiPath(options.slug, page.id)}/archive`, { author: 'lifecycle' });
  }

  // 2.5) P0-1：done 卡的工人任务会话结束，避免会话随工人寿命继续增长。
  if (options.apply) {
    const assignees = [...new Set(analysis.doneCards.map((card) => card.assignee).filter(Boolean))];
    for (const workerId of assignees) await endActiveSession(client, options.slug, workerId);
  }

  // 4) 收尾页先写（频道归档后仍可读）。
  const body = buildClosureBody(analysis, obsolete, channelSummary, options);
  if (closurePage) {
    await client.patch(wikiPath(options.slug, closurePage.id), {
      rev: closurePage.currentRev,
      bodyMd: body,
      title: options.title,
      note: 'project-lifecycle close',
      archived: false,
    });
  } else {
    await client.post(`${projectPath(options.slug)}/wiki/pages`, {
      title: options.title,
      slug: options.closureSlug,
      bodyMd: body,
      tags: ['closure', 'lifecycle', ...(options.phase ? [options.phase] : [])],
      author: 'lifecycle',
      note: 'project-lifecycle close',
    });
  }

  // 4) 频道先发收尾通知，再归档；只处理本次选中的频道。
  const human = state.humans[0] ?? null;
  const doneTotal = analysis.boards.reduce((sum, board) => sum + board.done, 0);
  const total = analysis.boards.reduce((sum, board) => sum + board.total, 0);
  for (const channel of archiveChannels) {
    if (human) {
      try {
        await client.post(`${channelPath(options.slug, channel.id)}/messages`, {
          body: `${options.phase ? options.phase + ' 阶段' : '项目'}收尾：${doneTotal}/${total} 完成；收尾页见 wiki \`${options.closureSlug}\`。本频道即将归档，历史仍可检索。`,
          sender: human.id,
          kind: 'human',
        });
      } catch (error) {
        failures.push(`发收尾消息失败 #${channel.name}: ${error.message}`);
      }
    }
    try {
      await client.post(`${channelPath(options.slug, channel.id)}/archive`, { actorId: 'lifecycle' });
    } catch (error) {
      failures.push(`归档频道失败 #${channel.name}: ${error.message}`);
    }
  }

  // 5) 可选归档项目。
  if (options.archiveProject) {
    await client.patch(projectPath(options.slug), { archived: true });
  }

  return { command: 'close', applied: true, closeReady: true, analysis, obsolete, actions, archivedCards, failures };
}

function humanAudit(result) {
  const { project, boards, openCards, misplacedDone, channels, wiki, closeReady } = result.analysis;
  console.log(`${COLORS.dim}项目${COLORS.reset} ${project.slug} (${project.archivedAt ? 'archived' : 'active'})`);
  for (const board of boards) {
    console.log(`${COLORS.dim}看板${COLORS.reset} ${board.name}: ${board.done}/${board.total} done, ${board.open} open, ${board.misplacedDone} misplaced`);
    for (const card of board.cards.filter((item) => item.status !== 'done')) {
      console.log(`  ${COLORS.yellow}OPEN${COLORS.reset} ${card.id.slice(0, 8)} [${card.column}] ${card.title}`);
    }
  }
  for (const card of misplacedDone) console.log(`  ${COLORS.yellow}MISPLACED${COLORS.reset} ${card.id.slice(0, 8)} ${card.title}`);
  console.log(`${COLORS.dim}频道${COLORS.reset} active=${channels.active.map((channel) => '#' + channel.name).join(' ') || '-'} archived=${channels.archived.length}`);
  console.log(`${COLORS.dim}Wiki${COLORS.reset} active=${wiki.active} archived=${wiki.archived}${result.obsolete?.length ? `, obsolete=${result.obsolete.map((page) => page.slug).join(',')}` : ''}`);
  console.log(`${COLORS.dim}closeReady${COLORS.reset} ${closeReady ? COLORS.green + 'yes' : COLORS.red + 'no'}`);
  if (openCards.length) console.log(`${COLORS.red}close 需要先完成上述 open 卡${COLORS.reset}`);
}

function humanClose(result) {
  console.log(`close ${result.applied ? 'APPLY' : 'DRY-RUN'}：${result.closeReady ? 'ready' : 'blocked'}`);
  for (const action of result.actions) console.log(`- ${action.action} ${action.slug ?? action.name ?? action.cardId ?? ''}`);
  if (result.obsolete?.length) console.log(`失效 wiki: ${result.obsolete.map((page) => `${page.slug}(${page.reason})`).join(', ')}`);
  if (result.failures?.length) for (const failure of result.failures) console.log(`${COLORS.red}! ${failure}${COLORS.reset}`);
}

function writeReport(file, payload) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const runtime = readRuntime();
  const client = createClient(runtime);
  let result;
  if (options.command === 'start') result = await start(client, options);
  else if (options.command === 'close') result = await close(client, options);
  else {
    const state = await loadState(client, options.slug);
    if (!state.project) throw new Error(`项目 ${options.slug} 不存在`);
    const analysis = analyze(state, options);
    const obsolete = await detectObsolete(client, options.slug, state, options);
    result = { command: 'audit', applied: false, analysis, obsolete };
  }
  writeReport(options.report, result);
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else if (options.command === 'close') humanClose(result);
  else if (options.command === 'start') {
    console.log(`start ${options.apply ? 'APPLY' : 'DRY-RUN'}：${result.project.slug}`);
    if (result.actions.length === 0) console.log('已就绪，无需创建');
    for (const action of result.actions) console.log(`- ${action.action} ${action.name ?? action.slug ?? ''}`);
  } else humanAudit(result);
}

main().catch((error) => {
  console.error(`${COLORS.red}${error.message}${COLORS.reset}`);
  process.exitCode = 1;
});
