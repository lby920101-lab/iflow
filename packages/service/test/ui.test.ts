import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { CLIENT_CHANNELS } from '../src/ui/client/channels.js';
import { CLIENT_MARKDOWN } from '../src/ui/client/markdown.js';
import { CLIENT_THEME } from '../src/ui/client/theme.js';
import { CLIENT_HOME } from '../src/ui/client/home.js';
import { CLIENT_WIKI } from '../src/ui/client/wiki.js';
import { CLIENT_TEMPLATES } from '../src/ui/client/templates.js';
import { renderWorkbench } from '../src/ui/index.js';
import { renderMarkdown } from '@iflow/shared';

const model = { version: '0.1.0', port: 5000, pid: 42, schemaVersion: 2, home: 'C:/tmp/iflow' };

interface FakeElement {
  attrs: Record<string, string>;
  textContent: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: () => void): void;
  press(): void;
}

function fakeElement(initial: Record<string, string> = {}): FakeElement {
  const attrs: Record<string, string> = { ...initial };
  const listeners: Array<() => void> = [];
  return {
    attrs,
    textContent: '',
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    setAttribute: (name, value) => {
      attrs[name] = value;
    },
    addEventListener: (type, listener) => {
      if (type === 'click') listeners.push(listener);
    },
    press: () => {
      for (const listener of listeners) listener();
    },
  };
}

/** 在 vm 里跑主题模块：返回可断言的假 DOM 与存储。 */
function bootTheme(options: { stored?: string; prefersDark?: boolean } = {}) {
  const storage = new Map<string, string>();
  if (options.stored !== undefined) storage.set('iflow.theme', options.stored);
  const root = fakeElement();
  const meta = fakeElement({ content: '' });
  const group = fakeElement();
  const system = fakeElement({ 'data-theme-value': 'system' });
  const light = fakeElement({ 'data-theme-value': 'light' });
  const dark = fakeElement({ 'data-theme-value': 'dark' });
  const buttons = [system, light, dark];
  const context = vm.createContext({
    document: {
      documentElement: root,
      getElementById: (id: string) => (id === 'theme-color' ? meta : id === 'theme-switch' ? group : null),
      querySelectorAll: () => buttons,
    },
    window: {
      matchMedia: () => ({ matches: options.prefersDark === true, addEventListener: () => undefined }),
    },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    },
    t: (key: string) => 'T:' + key,
  }) as Record<string, unknown>;
  new vm.Script(CLIENT_THEME).runInContext(context);
  (context.initTheme as () => void)();
  return { root, meta, group, buttons, storage };
}

/** 从客户端脚本里切出函数源码（花括号配对），用于直接跑真实实现。 */
function sourceBlock(source: string, start: number): string {
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('unterminated block at ' + start);
}

function functionSource(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error('missing ' + signature);
  return sourceBlock(source, start);
}

interface MentionOption {
  name: string;
  kind: string;
  id?: string;
  token: string;
  status?: string;
}

interface MentionWorker {
  id: string;
  name: string;
  status?: string;
}

interface MentionHuman {
  id: string;
  name: string;
}

/** 跑真实的 mentionCandidateList()，注入全项目名单与频道成员。 */
function mentionOptions(
  workers: MentionWorker[],
  humans: MentionHuman[],
  members: Array<{ workerId: string; workerName: string }>,
  humanMembers: Array<{ humanId: string; humanName: string }>,
): MentionOption[] {
  const script = `${functionSource(CLIENT_CHANNELS, 'function mentionCandidateList()')}\nmentionCandidateList();`;
  const context = vm.createContext({ workers, humans, members, humanMembers });
  return vm.runInContext(script, context) as MentionOption[];
}

/** 跑真实的 currentMention()，光标在 value 末尾。 */
function currentMentionAt(value: string, caret = value.length) {
  const script = `${functionSource(CLIENT_CHANNELS, 'function currentMention()')}\ncurrentMention();`;
  const context = vm.createContext({ input: { value, selectionStart: caret, selectionEnd: caret } });
  return vm.runInContext(script, context) as { start: number; end: number; query: string } | null;
}

/** 跑真实的 closeMention + keydown 处理器，喂假输入框断言 aria 状态。 */
function bootMentionKeyboard() {
  const attrs: Record<string, string> = {
    'aria-activedescendant': 'mention-option-0',
    'aria-expanded': 'true',
  };
  const input = {
    value: '@',
    selectionStart: 1,
    selectionEnd: 1,
    focus: () => undefined,
    setSelectionRange: () => undefined,
    setAttribute: (name: string, value: string) => {
      attrs[name] = value;
    },
    removeAttribute: (name: string) => {
      delete attrs[name];
    },
    getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
  };
  const mention = {
    open: true,
    items: [{ token: '@all' }, { token: '@dev' }],
    active: 0,
    start: 0,
    end: 1,
  };
  const mentionBox = { hidden: false };
  const picked: number[] = [];
  const context = vm.createContext({
    input,
    mention,
    mentionBox,
    renderMention: () => undefined,
    pickMention: (index: number) => {
      picked.push(index);
    },
  });
  vm.runInContext(functionSource(CLIENT_CHANNELS, 'function closeMention()'), context);
  const mentionGuard = CLIENT_CHANNELS.indexOf('if (mention.open && !event.isComposing)');
  const handlerStart = CLIENT_CHANNELS.lastIndexOf('function (event)', mentionGuard);
  const handler = vm.runInContext(
    `(${sourceBlock(CLIENT_CHANNELS, handlerStart)})`,
    context,
  ) as (event: Record<string, unknown>) => void;
  return { handler, attrs, mention, mentionBox, picked };
}

function pressKey(handler: (event: Record<string, unknown>) => void, key: string): boolean {
  let prevented = false;
  handler({
    key,
    isComposing: false,
    shiftKey: false,
    preventDefault: () => {
      prevented = true;
    },
  });
  return prevented;
}

describe('workbench SPA', () => {
  it('emits syntactically valid inline client scripts', () => {
    const html = renderWorkbench(model);
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map((match) => match[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(() => new vm.Script(String(script))).not.toThrow();
  });

  it('ships both locales and the project/status routes', () => {
    const html = renderWorkbench(model);
    expect(html).toContain("'zh-CN'");
    expect(html).toContain('en:');
    expect(html).toContain('#/status');
    expect(html).toContain('/v1/projects');
    expect(html).toContain('/events?since=0');
    expect(html).toContain('工人与会话日志');
    expect(html).toContain('/log');
    expect(html).toContain('/export');
  });

  it('ships the modern app shell (sidebar, brand, topbar, tokens) without external assets', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('class="app"');
    expect(html).toContain('class="sidebar"');
    expect(html).toContain('class="brand"');
    expect(html).toContain('class="topbar"');
    expect(html).toContain('<title>iflow 工作台</title>');
    expect(html).toContain('--surface');
    expect(html).toContain('@media (prefers-color-scheme: dark)');
    expect(html).toContain(':root:not([data-theme="light"])');
    expect(html).toContain('.msg-avatar');
    expect(html).toContain("'msg-avatar'");
  });

  it('ships the channel chat shell: grouping, day dividers, hover actions, composer, jump-to-latest', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      '.chat-head',
      '.day-divider',
      '.msg-cont',
      '.msg-actions',
      '.reply-bar',
      '.composer-row',
      '.mention-pop',
      '.mention-item',
      'mentionCandidateList',
      'pickMention',
      'syncMention',
      'aria-autocomplete',
      '@all',
      'decorateMentions',
      'mention-self',
      '--mention',
      '.jump-latest',
      'msg-cont',
      'setReply',
      'copyText',
      'dayLabel',
    ]) {
      expect(html).toContain(needle);
    }
  });

  it('renders message Markdown through the whitelist renderer', () => {
    const context = vm.createContext({});
    const output = vm.runInContext(
      `${CLIENT_MARKDOWN}\nrenderMarkdownSafe('**bold**\\n\\n- item\\n\\n<script>alert(1)</script>')`,
      context,
    ) as string;
    expect(output).toContain('<strong>bold</strong>');
    expect(output).toContain('<ul><li>item</li></ul>');
    expect(output).toContain('&lt;script&gt;');
    expect(output).not.toContain('<script>');
  });

  it('ships the persistent three-column shell with one chat scroll and no magic heights', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      'id="project-rail"',
      'id="channel-rail"',
      'chat-panel',
      'body[data-route="channel"]',
      'skip-link',
      'function setShell',
      'function renderRail',
      'openMembersDrawer',
      'chat-menu',
    ]) {
      expect(html).toContain(needle);
    }
    expect(html).not.toMatch(/calc\(100vh\s*-\s*\d+px\)/u);
    expect(html).not.toMatch(/min-height:\s*(420|360)px/u);
    expect(html).toContain('class="skip-link" type="button"');
    expect(html).not.toContain('href="#message-stream"');
    expect(html).toContain("querySelector('.skip-link')");
    expect(html).toContain('renderMarkdownSafe(message.body)');
    expect(html).toContain('.msg-text p');
    expect(html).toContain('.msg-stream');
    expect(html).toContain('overflow-y: auto');
  });

  it('ships a tri-state theme switch in the topbar with system as the default', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('class="theme-switch"');
    expect(html).toContain('id="theme-switch"');
    expect(html).toContain('role="group"');
    expect(html).toContain('data-theme-value="system"');
    expect(html).toContain('data-theme-value="light"');
    expect(html).toContain('data-theme-value="dark"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('跟随系统');
    // 三态文案进 i18n，切 locale 时同步
    expect(html).toContain("themeSystem: '跟随系统'");
    expect(html).toContain("themeDark: 'Dark'");
  });

  it('keeps dark tokens for both the system preference and the manual override', () => {
    const html = renderWorkbench(model);
    expect(html).toContain(':root[data-theme="light"] { color-scheme: light; }');
    expect(html).toContain(':root[data-theme="dark"] {');
    // 系统媒体查询 + 手动深色两块 token 必须同时存在（CSS 无 mixin，故重复一份）
    expect(html.match(/--bg: #0f1115/gu)?.length).toBe(2);
    expect(html).toContain('.theme-switch button[aria-pressed="true"]');
  });

  it('applies the saved theme in <head> before the body paints (no flash)', () => {
    const html = renderWorkbench(model);
    const head = html.slice(0, html.indexOf('\n<body>'));
    expect(head).toContain("localStorage.getItem('iflow.theme')");
    expect(head).toContain("setAttribute('data-theme', mode)");
    expect(head).toContain('matchMedia');
    expect(head).toContain('id="theme-color"');
  });

  it('defaults to system, honours the stored mode, and persists clicks', () => {
    const fresh = bootTheme();
    expect(fresh.root.getAttribute('data-theme')).toBe('system');
    expect(fresh.buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(fresh.buttons[1].getAttribute('aria-pressed')).toBe('false');
    expect(fresh.meta.getAttribute('content')).toBe('#f5f6f8');

    const stored = bootTheme({ stored: 'dark' });
    expect(stored.root.getAttribute('data-theme')).toBe('dark');
    expect(stored.meta.getAttribute('content')).toBe('#0f1115');
    expect(stored.buttons[2].getAttribute('aria-pressed')).toBe('true');
    expect(stored.buttons[0].getAttribute('aria-pressed')).toBe('false');

    // 非法存量值回落到 system
    expect(bootTheme({ stored: 'neon' }).root.getAttribute('data-theme')).toBe('system');

    // 点击立即生效并写入 localStorage
    fresh.buttons[1].press();
    expect(fresh.root.getAttribute('data-theme')).toBe('light');
    expect(fresh.storage.get('iflow.theme')).toBe('light');
    expect(fresh.buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(fresh.buttons[0].getAttribute('aria-pressed')).toBe('false');
    expect(fresh.meta.getAttribute('content')).toBe('#f5f6f8');

    fresh.buttons[2].press();
    expect(fresh.root.getAttribute('data-theme')).toBe('dark');
    expect(fresh.storage.get('iflow.theme')).toBe('dark');
    expect(fresh.meta.getAttribute('content')).toBe('#0f1115');

    // 「跟随系统」也存下来，刷新后继续跟随
    fresh.buttons[0].press();
    expect(fresh.root.getAttribute('data-theme')).toBe('system');
    expect(fresh.storage.get('iflow.theme')).toBe('system');
  });

  it('keeps system mode on the OS preference instead of freezing a colour', () => {
    const darkOS = bootTheme({ prefersDark: true });
    expect(darkOS.root.getAttribute('data-theme')).toBe('system');
    expect(darkOS.meta.getAttribute('content')).toBe('#0f1115');
    expect(bootTheme({ prefersDark: false }).meta.getAttribute('content')).toBe('#f5f6f8');
  });

  it('ships the channel list, message stream, members drawer, and archive/interrupt actions', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('/channels');
    expect(html).toContain('message-stream');
    expect(html).toContain('中断全部成员');
    expect(html).toContain('归档频道');
    expect(html).toContain('成员与监听级别');
    expect(html).toContain('这个频道还没有消息');
    expect(html).toContain('q=');
    expect(html).toContain('LIKE 兜底');
  });

  it('ships the worker detail route, sections, delete confirm gate and 404 state', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      'workerDetailMatch',
      'renderWorkerDetail',
      '/overview',
      'worker-detail',
      'worker-head',
      'worker-grid',
      'worker-section',
      'worker-actions',
      'worker-perm',
      'toolsSnapshot',
      'delete-worker-dialog',
      'delete-worker-name',
      'delete-worker-confirm',
      'deleteWorkerHint',
      'deleteWorkerBusy',
      'deleteWorkerBusyHint',
      'workerNotFound',
      "t('pause')",
      "t('resume')",
      "t('deleteWorker')",
      '工人详情',
      'Worker detail',
      'expensiveTurns',
      'costTurns',
      'worker-turns',
    ]) {
      expect(html).toContain(needle);
    }
    // 删除确认门禁：输入名匹配前按钮 disabled；重试/404 走页面错误态，不 alert。
    expect(html).toContain('input.value !== worker.name');
    expect(html).toContain('deleteWorkerHint');
    expect(html).toContain('aria-modal');
    expect(html).toContain('trapTab');
  });

  it('ships worker detail entry points and the Dashboard nav label (P17)', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      'id="nav-projects">Dashboard',
      "navHome: 'Dashboard'",
      "details: '详情'",
      'workerDetailHref',
      'workerDetailHref(slug, person.id)',
      'workerDetailHref(data.slug, worker.id)',
      'workerDetailHref(slug, member.workerId)',
      'workerHrefOf',
      'senderHref',
      "senderEl.className = 'msg-sender'",
      'boardWorkerLink',
      'admin-avatar-link',
      "detail.textContent = t('details')",
      'a.rail-person',
      'a.member-name',
    ]) {
      expect(html).toContain(needle);
    }
    // 顶部导航第一个链接仍指向首页 Dashboard 路由。
    expect(html).toContain('href="#/projects" id="nav-projects"');
  });

  it('ships the A3b roleplay editor and A2b detail P2 fixes', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      'roleplay-section',
      'roleplay-enabled',
      'roleplay-style',
      'roleplay-save',
      'roleplay-reset',
      'roleplay-status',
      'roleplayUnsupported',
      'roleplayEmptyHint',
      'roleplayRuntimeHint',
      'roleplayDirty',
      "t('roleplaySave')",
      'aria-live',
      'openSimpleConfirm',
      'onRoute',
      "window.addEventListener('hashchange', onRoute)",
      "window.addEventListener('popstate', onRoute)",
      'app.inert = true',
    ]) {
      expect(html).toContain(needle);
    }
    // 旧服务返回 null/undefined 时不崩：走 unsupported 分支。
    expect(html).toContain('typeof data.roleplay.enabled !==');
    // 保存 payload 只带 enabled/style；dirty 才可保存。
    expect(html).toContain('roleplay: { enabled: roleplayEnabled.checked');
    expect(html).toContain('roleplaySave.disabled = roleplaySaving || !roleplayDirty()');
    // 原生 confirm 已移除（重启/中断都走 openSimpleConfirm）。
    expect(html).not.toContain('window.confirm');
    expect(html).not.toContain("if (!confirm(t('confirmRestart')))");
    // i18n 键：source/kind/status/exit/permission/period
    for (const key of [
      'sourceTemplate',
      'sourceNone',
      'kindNormal',
      'kindHr',
      'statusPaused',
      'exitTurnEnd',
      'permManageHandoffs',
      'periodWeek',
      'roleplaySave',
    ]) {
      expect(html).toContain(key);
    }
  });

  it('ships the collapsible people rail group with persistence and keyboard semantics', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      'iflow.rail.peopleCollapsed',
      'rail-people',
      "setAttribute('data-group', 'people')",
      "setAttribute('data-key', 'people')",
      "createElement('summary')",
      'peopleDetails.open = !peopleCollapsed',
      'peopleDetails.addEventListener(\'toggle\'',
      "data-focus', 'people'",
    ]) {
      expect(html).toContain(needle);
    }
    // 不新增 innerHTML；滚动/抽屉样式仍由 CSS 负责。
    expect(html).not.toContain('peopleGroup.innerHTML');
    expect(html).not.toContain('rail.innerHTML');
    expect(html).toContain('min-height: 44px');
  });

  it('ships the A5 visual consistency tokens: status dots, avatars, chips, focus and empty states', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      '.status-dot',
      '.status-dot.attention',
      '.avatar',
      '.avatar-sm',
      '.avatar-md',
      '.avatar-lg',
      '.avatar-c1',
      '.avatar-c6',
      '.chip',
      '.chip-archived',
      '.chip-roleplay-on',
      '.chip-roleplay-off',
      ':focus-visible',
      '@media (pointer: coarse)',
      '.empty',
      '.empty-compact',
      'avatarFor',
      'min-height: 36px',
    ]) {
      expect(html).toContain(needle);
    }
    // 44px 只在粗指针/<900 的媒体块里；桌面基础行高保持 36。
    expect(html).toContain('@media (pointer: coarse), (max-width: 899.98px)');
    expect(html).not.toContain('avatar.innerHTML');
    expect(html).not.toContain('statusDot.innerHTML');
    expect(html).not.toContain('rail.innerHTML');
  });

  it('ships the B2b home dashboard with real loading/empty/error states', () => {
    const html = renderWorkbench(model);
    expect(html).not.toContain('\uFEFF');
    for (const needle of [
      'function renderHome',
      'homeIsEmpty',
      'home-loading',
      'home-error',
      'home-empty',
      'home-stats',
      'home-projects-grid',
      'home-activity',
      'home-alerts',
      'home-show-archived',
      'homeHideArchived',
      'homeShowArchived',
      'home-refresh',
      'iflow.lastProject',
      'iflow.lastChannelId',
      "setAttribute('role', 'list')",
      'aria-live',
      'lastMessage',
      'homeShort(project.lastMessage.preview, 80)',
    ]) {
      expect(html).toContain(needle);
    }
    // 根因回归：boot 的 #/projects 分支不再写死空态/详情占位。
    expect(html).not.toContain("view.appendChild(text('p', t('empty'), 'empty'))");
    expect(html).not.toContain("view.appendChild(text('p', t('detail'), 'muted'))");

    const context = vm.createContext({}) as Record<string, unknown>;
    new vm.Script(CLIENT_HOME).runInContext(context);
    const isEmpty = context.homeIsEmpty as (data: { projects: unknown[] }) => boolean;
    const short = context.homeShort as (value: string, max: number) => string;
    expect(isEmpty({ projects: [] })).toBe(true);
    expect(isEmpty({ projects: [{}] })).toBe(false);
    expect(isEmpty({ projects: [{}, {}, {}] })).toBe(false);
    expect(short('x'.repeat(100), 80)).toHaveLength(80);
    expect(short('short', 80)).toBe('short');

    // 同项目浏览保留频道；真正切项目才清 lastChannel。
    const storage = new Map<string, string>();
    storage.set('iflow.lastProject', 'project-a');
    storage.set('iflow.lastChannelId', 'old-channel');
    storage.set('iflow.lastChannelName', 'old-channel-name');
    const rememberContext = vm.createContext({
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    }) as Record<string, unknown>;
    new vm.Script(CLIENT_HOME).runInContext(rememberContext);
    const remember = rememberContext.rememberProject as (slug: string) => void;
    remember('project-a');
    expect(storage.get('iflow.lastChannelId')).toBe('old-channel');
    expect(storage.get('iflow.lastChannelName')).toBe('old-channel-name');
    remember('project-b');
    expect(storage.get('iflow.lastProject')).toBe('project-b');
    expect(storage.has('iflow.lastChannelId')).toBe(false);
    expect(storage.has('iflow.lastChannelName')).toBe(false);
  });

  it('ships the C2 wiki tree: sorting, breadcrumb, archive toggle, create/move and no innerHTML', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      'wikiTreePane',
      'wikiBreadcrumb',
      'wikiSortTree',
      'wikiFindPath',
      'wikiExpandPath',
      'wikiTreeHref',
      'wikiOpenCreate',
      'wikiOpenMove',
      'wikiIncludeArchived',
      'wikiSubtreeIds',
      'wiki-tree-pane',
      'wiki-tree-toggle',
      'wiki-tree-children',
      'wiki-breadcrumb',
      'wiki-tree-archived',
      'aria-current',
      "localeCompare(String(b.page.title), 'zh-CN', { numeric: true })",
    ]) {
      expect(html).toContain(needle);
    }
    // 树代码不拼 innerHTML；只信任 children，不用 parentId 重嵌。
    expect(html).not.toContain('wikiTree.innerHTML');
    expect(html).not.toContain('wikiBreadcrumb.innerHTML');
    expect(html).toContain('wikiFlatten(tree, 0)');
    expect(html).toContain('page.status === \'archived\'');
    const context = vm.createContext({}) as Record<string, unknown>;
    new vm.Script(CLIENT_WIKI).runInContext(context);
    const sort = context.wikiSortTree as (nodes: Array<{ page: { title: string; slug: string }; children: unknown[] }>) => Array<{ page: { title: string } }>;
    const sorted = sort([
      { page: { title: '页面 10', slug: 'p10' }, children: [] },
      { page: { title: '页面 2', slug: 'p2' }, children: [] },
      { page: { title: '页面 2', slug: 'p1' }, children: [] },
    ]);
    expect(sorted.map((node) => node.page.slug)).toEqual(['p1', 'p2', 'p10']);
  });

  it('ships the admin workers and dispatch views (T4.5/T4.12)', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('/admin/workers');
    expect(html).toContain('/admin/audit');
    expect(html).toContain('/dispatch/queue');
    expect(html).toContain('/dispatch-now');
    expect(html).toContain("t('interrupt')");
    expect(html).toContain("t('restart')");
    expect(html).toContain("t('adjustBudget')");
    expect(html).toContain("t('deferred')");
  });

  it('ships the P5 board view: columns, CAS actions, drawer, and keyboard-reachable move buttons', () => {
    const html = renderWorkbench(model);
    expect(html).toContain("renderBoardList");
    expect(html).toContain("renderBoardDetail");
    expect(html).toContain('board-cols');
    expect(html).toContain('board-card');
    expect(html).toContain('card-drawer');
    expect(html).toContain('/boards/');
    expect(html).toContain("'/move'");
    expect(html).toContain('保存（CAS）');
    expect(html).toContain('当前 rev=');
    // 不引拖拽库：移动是按钮（原生键盘可达），没有 drag 事件绑定。
    expect(html).not.toContain('draggable');
    expect(html).not.toContain('dragstart');
  });

  it('ships the P5 wiki editor, preview, diff and history', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('renderWikiList');
    expect(html).toContain('renderWikiPage');
    expect(html).toContain("'/search?q='");
    expect(html).toContain('编辑器');
    expect(html).toContain('保存（新版本）');
    expect(html).toContain('md-diff');
    expect(html).toContain('回滚');
    expect(html).toContain('renderMarkdownSafe');
  });

  it('client-side markdown renderer matches the shared whitelist byte for byte', () => {
    const context = vm.createContext({}) as Record<string, unknown>;
    new vm.Script(CLIENT_MARKDOWN).runInContext(context);
    const render = context.renderMarkdownSafe as (source: string) => string;
    expect(typeof render).toBe('function');
    const corpus = [
      '',
      '# 标题',
      '## 二级 **粗体** 与 *斜体* 和 `code`',
      '段落一\n段落二',
      '- 一\n- 二\n  - 缩进按文本处理',
      '1. 第一\n2. 第二',
      '> 引用\n> 第二行',
      '---',
      '```ts\nconst a = 1 < 2;\n```',
      '<script>alert(1)</script>',
      '<img src=x onerror="alert(1)">',
      '[ok](https://example.com/a?b=1&c=2)',
      '[bad](javascript:alert(1))',
      '[rel](./docs/a.md) 与 [anchor](#x) 与 [mail](mailto:a@b.test)',
      '转义 \\*不是斜体\\* 与 a_b_c',
      '[x](https://a.test/"onmouseover=alert(1))',
      '行内 <b>标签</b> 应被转义',
      'emoji 😀 与中文标点（测试）',
      '| a | b |\n| --- | ---: |\n| 1 | 2 |',
      '| 名称 | 状态 |\n| :---: | --- |\n| dev | 空闲 |',
      '- [ ] 未做\n- [x] 已做',
      '1. [ ] 一\n2. [x] 二',
      '- 普通项\n- [x] 任务项',
      '- 一\n  - 1.1\n  - 1.2\n- 二',
      '1. 甲\n   1. 甲一\n2. 乙',
      '- [ ] 父\n  - [x] 子',
      '~~删除~~ 与 **粗体里的 ~~删除~~**',
    ];
    for (const source of corpus) {
      expect(render(source)).toBe(renderMarkdown(source));
    }
  });

  it('ships the P8 service restart button and 3s recovery probe', () => {
    const html = renderWorkbench(model);
    expect(html).toContain('/v1/service/restart');
    expect(html).toContain("t('restartService')");
    expect(html).toContain('pollRestartHealth');
    expect(html).toContain('stopRestartPoll');
    expect(html).toContain('3000');
    expect(html).toContain('location.reload');
  });

  it('ships the P15 three-column shell with a single channel scroll area', () => {
    const html = renderWorkbench(model);
    // 三栏：项目栏 + 频道侧栏 + 内容；只有频道路由锁高。
    expect(html).toContain('id="project-rail"');
    expect(html).toContain('id="channel-rail"');
    expect(html).toContain('项目导航');
    expect(html).toContain('body[data-route="channel"]');
    expect(html).toContain('body.dataset.rail');
    expect(html).toContain('rail-person');
    expect(html).toContain('member-drawer');
    expect(html).toContain('chat-panel');
    expect(html).toContain("'复制频道 ID'");
    // 旧高度魔法数与固定成员栏必须消失。
    expect(html).not.toContain('calc(100vh -');
    expect(html).not.toContain('.chat-body');
    expect(html).not.toContain('.chat-members');
    expect(html).not.toMatch(/min-height:\s*(420|360)px/u);
  });

  it('does not load any external resource', () => {
    const html = renderWorkbench(model);
    const withoutLocal = html.replaceAll('127.0.0.1', '');
    expect(withoutLocal).not.toMatch(/https?:\/\//u);
  });

  it('counts duplicates over the whole project roster when choosing @id tokens', () => {
    const options = mentionOptions(
      [
        { id: 'w-alice', name: 'alice', status: 'idle' },
        // 频道外同名：不在 members 里，但仍参与重名计数。
        { id: 'w-alice-out', name: 'alice', status: 'working' },
        { id: 'w-bob', name: 'bob', status: 'idle' },
      ],
      [
        { id: 'h-carol', name: 'carol' },
        { id: 'h-carol-out', name: 'carol' },
      ],
      [
        { workerId: 'w-alice', workerName: 'alice' },
        { workerId: 'w-bob', workerName: 'bob' },
      ],
      [{ humanId: 'h-carol', humanName: 'carol' }],
    );
    const byName = (name: string) => options.find((item) => item.name === name);
    // 频道外同名也参与计数：插 @id，服务端才能消歧。
    expect(byName('alice')?.token).toBe('@w-alice');
    expect(byName('bob')?.token).toBe('@bob');
    // 工人/人工跨类型同名同样走 id。
    expect(byName('carol')?.token).toBe('@h-carol');
    // 候选仍只含频道成员：频道外的 alice 不出现。
    expect(options.filter((item) => item.name === 'alice')).toHaveLength(1);
    expect(options[0]).toMatchObject({ kind: 'all', token: '@all' });
  });

  it('opens mention candidates after Chinese punctuation and rejects word characters', () => {
    for (const before of [' ', '(', '（', '【', ',', '，', '。', '：', '！', '？', '、', '；']) {
      expect(currentMentionAt(`${before}@de`)).toMatchObject({ start: 1, query: 'de' });
    }
    expect(currentMentionAt('@de')).toMatchObject({ start: 0, query: 'de' });
    // 句末标点后直接 @：空查询也应给出候选（弹「所有人」+ 全部成员）。
    expect(currentMentionAt('。@')).toMatchObject({ start: 1, query: '' });
    for (const before of ['a', '9', '_', '。a']) {
      expect(currentMentionAt(`${before}@de`)).toBeNull();
    }
    expect(currentMentionAt('。@de f')).toBeNull();
  });

  it('ships the employee template page, skill library, and skills/tools/permissions/roleplay editors', () => {
    const html = renderWorkbench(model);
    for (const needle of [
      'templatesMatch',
      'renderTemplates',
      "['templates', '员工模板']",
      "prepareProjectPage(templatesSlug, 'templates')",
      'template-form',
      'template-tools-whitelist',
      'template-tools-grid',
      'template-permissions-custom',
      'template-perm-grid',
      'template-roleplay-enabled',
      'template-roleplay-style',
      'template-skills-picker',
      'template-add-skill',
      'template-save',
      'template-delete',
      'skill-modal',
      'skill-name',
      'skill-description',
      'skill-instructions',
      'skill-save',
      'skills-library',
      'projectSkillsRoot',
      'globalSkillsRoot',
      'templateDefaultPermissions',
      'templateHasCustomPermissions',
      "t('templateSkillsHint')",
      "t('permissionsCustomHint')",
      "t('toolsWhitelistHint')",
      '/skills'
    ]) {
      expect(html).toContain(needle);
    }
    expect(CLIENT_TEMPLATES).not.toContain('innerHTML');

    const context = vm.createContext({}) as Record<string, unknown>;
    new vm.Script(CLIENT_TEMPLATES).runInContext(context);
    const kebab = context.templateKebab as (value: unknown) => boolean;
    expect(kebab('code-review')).toBe(true);
    expect(kebab('iflow-collab-2')).toBe(true);
    expect(kebab('Bad Name')).toBe(false);
    expect(kebab('bad--name')).toBe(false);
    expect(kebab('')).toBe(false);

    const defaults = context.templateDefaultPermissions as (kind: string) => Record<string, boolean>;
    expect(defaults('normal')).toMatchObject({ createWorker: false, manageHandoffs: true, manageTemplates: false });
    expect(defaults('hr')).toMatchObject({ createWorker: true, manageHandoffs: true, manageTemplates: true });
    expect(Object.keys(defaults('normal'))).toHaveLength(6);

    const hasCustom = context.templateHasCustomPermissions as (tools: unknown) => boolean;
    expect(hasCustom({})).toBe(false);
    expect(hasCustom({ permissions: {} })).toBe(false);
    expect(hasCustom({ permissions: { manageHandoffs: false } })).toBe(true);

    const catalog = context.TEMPLATE_TOOL_CATALOG as string[];
    expect(catalog).toContain('worker_create');
    expect(catalog).toContain('template_create');
    expect(catalog).toContain('board_submit_card');
    expect(catalog).not.toContain('human_post');
  });

  it('drives aria-activedescendant with ↑/↓ and clears it on close', () => {
    const harness = bootMentionKeyboard();
    expect(pressKey(harness.handler, 'ArrowDown')).toBe(true);
    expect(harness.mention.active).toBe(1);
    expect(harness.attrs['aria-activedescendant']).toBe('mention-option-1');
    pressKey(harness.handler, 'ArrowUp');
    expect(harness.attrs['aria-activedescendant']).toBe('mention-option-0');
    // 到顶回绕，保证 aria 始终指向存在的选项。
    pressKey(harness.handler, 'ArrowUp');
    expect(harness.attrs['aria-activedescendant']).toBe('mention-option-1');
    pressKey(harness.handler, 'Enter');
    expect(harness.picked).toEqual([1]);
    expect(pressKey(harness.handler, 'Escape')).toBe(true);
    expect(harness.attrs['aria-activedescendant']).toBeUndefined();
    expect(harness.attrs['aria-expanded']).toBe('false');
    expect(harness.mentionBox.hidden).toBe(true);
    expect(harness.mention.open).toBe(false);
    // 静态断言：候选项稳定 id；打开与键盘路径都设置；关闭移除。
    expect(CLIENT_CHANNELS).toContain("row.id = 'mention-option-' + index;");
    expect(CLIENT_CHANNELS.match(/setAttribute\('aria-activedescendant'/gu)).toHaveLength(2);
    expect(CLIENT_CHANNELS).toContain("removeAttribute('aria-activedescendant')");
  });
});
