/**
 * SPA 核心：i18n / 状态 / 通用 DOM 与 API 助手 / 项目列表 / 新建项目 / 事件流
 *
 * 由 P5 T5.7 从单文件 ui.ts 拆出；内容是内联客户端脚本的一个片段，
 * 由 ui/index.ts 按序拼接进同一个 IIFE（函数声明在同一作用域内提升）。
 */
export const CLIENT_CORE = `
  var I18N = {
    'zh-CN': {
      title: 'iflow 工作台', navHome: 'Dashboard', details: '详情', projects: '项目', status: '状态', newProject: '新建项目', slug: '标识（slug）',
      name: '名称', create: '创建', cancel: '取消', loading: '加载中…', empty: '还没有项目，先建一个。',
      error: '出错了', health: '服务健康', unknown: '未知', archive: '归档', restore: '取消归档',
      archived: '已归档', active: '进行中', root: '根目录', concurrency: '并发上限', created: '创建时间',
      events: '最近事件', noEvents: '暂无事件', version: '版本', port: '端口', pid: '进程', schema: 'schema',
      home: '数据目录', upstream: '上游服务', back: '返回', detail: '项目详情', eventStream: '事件流',
      workers: '工人管理', dispatch: '调度', logs: '日志', interrupt: '中止', restart: '重启',
      adjustBudget: '调额', dispatchNow: '立即执行一次', queue: '队列', leases: '租约', deferred: '排队原因',
      nextWindow: '下次窗口', today: '今日', total: '累计', remaining: '剩余', lastActivity: '最近活动',
      statusLabel: '状态', refresh: '刷新', account: '账户', noWorkers: '暂无工人', noQueue: '队列为空',
      confirmInterrupt: '确认中止该工人？当前 turn 会被中断，工人进入 paused。',
      confirmRestart: '确认重启该工人？', budgetPrompt: '输入总额度（分，留空=不限）', audit: '审计流水',
      restartService: '重启服务', restarting: '正在重启…',
      restartHint: '服务会在原地重启；页面每 3 秒探测一次，恢复后自动刷新。数据存在本地库，不会丢。',
      theme: '主题', themeSystem: '跟随系统', themeLight: '浅色', themeDark: '深色',
      workerDetail: '工人详情', pause: '暂停', resume: '恢复', deleteWorker: '删除工人',
      workerNotFound: '工人不存在（可能已删除，或属于其他项目）',
      persona: '人设', tools: '工具', permissions: '权限', skills: '技能',
      listenLevel: '监听级别', budget: '预算', usage: '用量', sessions: '会话', cards: '名下卡', channels: '频道',
      kindLabel: '类型', presetLabel: '预置', modelLabel: '模型', sourceLabel: '来源', notConfigured: '未配置',
      declaredSkills: 'persona 声明（启发式）', availableSkills: 'skills/ 目录', derivationLabel: '推导',
      toolsSnapshot: '快照', toolsSnapshotNote: '旧工人的工具配置可能只能显示 worker 快照。',
      noBudget: '没有预算记录', noSessions: '暂无会话', noCards: '暂无卡', noChannels: '未加入频道',
      sessionOpen: '进行中', sessionEnded: '已结束', archivedBoard: '归档板', archivedChannel: '已归档',
      perTask: '单任务', period: '周期', spent: '已花', week: '本周',
      deleteWorkerTitle: '删除工人',
      deleteWorkerBody: '删除后会清理会话、租约、未完成卡、频道成员、预算，并删除该工人的工作区。此操作不可逆。',
      deleteWorkerHint: '输入工人名「{name}」以确认', confirm: '确认',
      deleteWorkerBusy: '工人仍在运行，中断尚未确认',
      deleteWorkerBusyHint: '请先暂停/重启该工人，等当前 turn 结束后再删除；不要重复提交。',
      deleteSuccess: '已删除工人', actionFailed: '操作失败', retry: '重试', working: '处理中…',
      toolsNote: '工具裁剪以 shared workerToolPolicy 为准。',
      roleplay: '角色扮演（实验性）', roleplayEnabled: '启用 roleplay', roleplayStyle: '角色风格',
      roleplayUnsupported: '当前服务版本不支持 roleplay，重启服务完成迁移后可用',
      roleplayEmptyHint: '已开启但风格为空：保存后不会注入角色设定',
      roleplayRuntimeHint: '保存后下一条频道消息生效；只影响频道表达，不影响思考/工具/卡片',
      roleplaySaved: '已保存；重启会话后生效', roleplayReset: '重置',
      roleplaySave: '保存', roleplayOn: '已开启', roleplayOff: '已关闭',
      sourceTemplate: '模板继承', sourceNone: '无配置',
      kindNormal: '普通', kindHr: 'HR',
      started: '开始', ended: '结束', exitReason: '退出原因',
      statusIdle: '空闲', statusRunning: '运行中', statusWaiting: '等待', statusAttention: '需关注', statusPaused: '已暂停',
      exitTurnEnd: '正常结束', exitInterrupted: '被中断', exitDisposed: '已销毁', exitCrashed: '崩溃', exitRestarted: '已重启',
      cardOpen: '待办', cardDone: '已完成',
      periodTotal: '累计', periodDay: '日', periodWeek: '周', periodMonth: '月',
      permCreateWorker: '创建工人', permInterruptOthers: '中断他人', permManageTemplates: '管理模板',
      permManageHandoffs: '管理交接', permArchiveChannel: '归档频道', permInterruptChannel: '中断频道',
      expensiveTurns: '最近 24h 最贵 turn', turn: 'Turn', contextTokens: '上下文',
      steps: '步数', coldMiss: '冷未命中', reason: '原因', noCostTurns: '最近 24h 没有 turn 记录',
      reasonDeepContext: '上下文过大', reasonColdMiss: '冷计价', reasonManySteps: '步数过多',
      reasonOutputHeavy: '输出偏多', reasonNormal: '正常',
      homeTitle: '工作台', homeRefresh: '刷新', homeShowArchived: '显示归档', homeHideArchived: '隐藏归档',
      homeStats: '概览',
      homeProjects: '项目', homeWorkers: '工人', homeOpenCards: '未完成卡', homeMessagesToday: '今日消息',
      homeArchivedProjects: '归档项目', continueLast: '继续上次', continueLastHint: '回到上次打开的频道',
      openProject: '打开项目', openBoard: '看板', recentActivity: '最近活动', homeAlerts: '告警',
      noAlerts: '没有告警', noActivity: '暂无活动', lastMessage: '最后消息', noMessages: '暂无消息',
      homeNewProject: '＋ 新建项目', serviceDegraded: '服务健康检查失败', generatedAt: '更新于',
      homeLoading: '正在加载工作台…', homeError: '工作台加载失败',
      alertWorkerAttention: '工人待人工', alertBudget: '预算耗尽', alertOverflow: '频道超限归档',
      wikiTree: '百科目录', wikiNewRoot: '新建根页', wikiNewChild: '新建子页', wikiMove: '移动父级',
      wikiMoveRoot: '移到根', wikiCreate: '创建', wikiTitle: '标题', wikiTarget: '目标父级',
      wikiNoPages: '还没有页面', wikiShowArchived: '显示归档', wikiBreadcrumb: '百科',
      wikiCollapse: '收起目录', wikiExpand: '展开目录',
      templates: '员工模板', templatesHint: '模板决定工人的技能、工具、权限与角色扮演；仅作用于当前项目。',
      newTemplate: '＋ 新建模板', editTemplate: '编辑模板', templateSelectHint: '从左侧选择一个模板进行编辑。',
      noTemplates: '还没有模板。新建一个，或运行 seed-team 铺内置模板。',
      templateName: '模板名称', templateKind: '工人类型', templatePersona: '人设 / 角色说明',
      templatePreset: 'Preset', templateModel: '模型', templateListen: '默认监听级别',
      templateBudget: '默认预算（分）', defaultBudgetTotal: '总额度（留空=不限）', defaultBudgetPerTask: '单任务额度（留空=不限）',
      defaultBudgetPeriod: '周期', templateSave: '保存模板', templateCreate: '创建模板', deleteTemplate: '删除模板',
      deleteTemplateTitle: '删除模板', deleteTemplateBody: '删除模板只影响后续招聘，不会改动已创建的工人。',
      templateSaved: '模板已保存', templateSkillsHint: '勾选的技能会复制到从这里招聘的工人；每次派工前会提示工人优先加载。其他可用技能仍可按需加载。',
      selectedSkillsMissing: '有已选技能不在目录中（已保留原值，取消勾选即可移除）。',
      skillsLibrary: '技能库', skillsLibraryHint: '项目技能保存在项目根的 .dsh/skills，可在 UI 新增/编辑；全局技能位于 DSH home，只读。',
      projectSkills: '项目技能', globalSkills: '全局技能（只读）', noProjectSkills: '还没有项目技能。',
      noGlobalSkills: '没有发现全局技能。', addSkill: '＋ 新建技能', editSkill: '编辑技能', deleteSkill: '删除技能',
      skillName: '技能名（kebab-case）', skillNameHint: '小写字母、数字和连字符，例如 code-review；创建后不可改名。',
      skillDescription: '简介（给模型路由用）', skillDescriptionHint: '说明什么时候该用这个技能，最多 500 字。',
      skillWhenToUse: '何时使用（可选）', skillInstructions: '技能说明 / 指令正文',
      skillInstructionsHint: '写入 SKILL.md 正文；会成为 AI 指令，请只添加可信内容。',
      skillSave: '保存技能', skillSaved: '技能已保存', skillDeleted: '技能已删除', newSkill: '新建技能',
      skillRequired: '技能名、简介和正文都不能为空，且技能名需为 kebab-case。',
      templateDeleted: '模板已删除',
      skillSourceProject: '项目', skillSourceGlobal: '全局', skillSourceMissing: '缺失',
      skillDeleteTitle: '删除技能', skillDeleteBody: '删除项目技能「{name}」？引用它的模板/工人会保留技能名并显示为缺失。',
      projectSkillsRoot: '项目技能目录', globalSkillsRoot: '全局技能目录',
      toolsWhitelist: '白名单模式（只允许勾选的工具）', toolsBlacklistHint: '当前为黑名单模式：勾选=允许，取消=禁用。',
      toolsWhitelistHint: '当前为白名单模式：只允许勾选的工具。', toolsScopeHint: '只对 iflow 插件工具生效；DSH 内置工具（bash/read/write 等）仍由 preset 决定。',
      permissionsDefault: '按工人类型使用默认权限', permissionsDefaultHint: '普通工人默认只能管理交接；HR 默认可创建工人、中断他人、管理模板、归档/中断频道。',
      permissionsCustom: '自定义权限', permissionsCustomHint: '勾选即显式覆盖默认权限；取消自定义后保存会恢复按类型默认。',
      templateRoleplayHint: '保存后下一条频道消息生效；只影响频道表达，不影响思考/工具/卡片。',
      selectedSkillsLabel: '已选技能', templateFormInvalid: '请检查模板名称和预算字段（金额需为非负整数）'
    },
    en: {
      title: 'iflow workbench', navHome: 'Dashboard', details: 'Details', projects: 'Projects', status: 'Status', newProject: 'New project', slug: 'Slug',
      name: 'Name', create: 'Create', cancel: 'Cancel', loading: 'Loading…', empty: 'No projects yet.',
      error: 'Error', health: 'Health', unknown: 'unknown', archive: 'Archive', restore: 'Restore',
      archived: 'archived', active: 'active', root: 'Root', concurrency: 'Max concurrency', created: 'Created',
      events: 'Recent events', noEvents: 'No events', version: 'Version', port: 'Port', pid: 'PID', schema: 'schema',
      home: 'Data home', upstream: 'Service', back: 'Back', detail: 'Project', eventStream: 'Event stream',
      workers: 'Workers', dispatch: 'Dispatch', logs: 'Logs', interrupt: 'Interrupt', restart: 'Restart',
      adjustBudget: 'Budget', dispatchNow: 'Dispatch now', queue: 'Queue', leases: 'Leases', deferred: 'Deferred',
      nextWindow: 'Next window', today: 'Today', total: 'Total', remaining: 'Remaining', lastActivity: 'Last activity',
      statusLabel: 'Status', refresh: 'Refresh', account: 'Account', noWorkers: 'No workers', noQueue: 'Queue empty',
      confirmInterrupt: 'Interrupt this worker? The current turn is cancelled and the worker becomes paused.',
      confirmRestart: 'Restart this worker?', budgetPrompt: 'Total budget in cents (blank = unlimited)', audit: 'Audit',
      restartService: 'Restart service', restarting: 'Restarting…',
      restartHint: 'The service restarts in place. The page probes every 3 seconds and reloads when it is back. Local data is kept.',
      theme: 'Theme', themeSystem: 'System', themeLight: 'Light', themeDark: 'Dark',
      workerDetail: 'Worker detail', pause: 'Pause', resume: 'Resume', deleteWorker: 'Delete worker',
      workerNotFound: 'Worker not found (deleted or in another project)',
      persona: 'Persona', tools: 'Tools', permissions: 'Permissions', skills: 'Skills',
      listenLevel: 'Listen level', budget: 'Budget', usage: 'Usage', sessions: 'Sessions', cards: 'Cards', channels: 'Channels',
      kindLabel: 'Kind', presetLabel: 'Preset', modelLabel: 'Model', sourceLabel: 'Source', notConfigured: 'Not configured',
      declaredSkills: 'Declared in persona (heuristic)', availableSkills: 'skills/ directory', derivationLabel: 'Derivation',
      toolsSnapshot: 'Snapshot', toolsSnapshotNote: 'Older workers may only expose the worker tool snapshot.',
      noBudget: 'No budget record', noSessions: 'No sessions', noCards: 'No cards', noChannels: 'Not in any channel',
      sessionOpen: 'open', sessionEnded: 'ended', archivedBoard: 'archived board', archivedChannel: 'archived',
      perTask: 'Per task', period: 'Period', spent: 'Spent', week: 'Week',
      deleteWorkerTitle: 'Delete worker',
      deleteWorkerBody: 'Deleting clears sessions, leases, open cards, channel memberships and budget, then removes the worker workspace. This cannot be undone.',
      deleteWorkerHint: 'Type the worker name “{name}” to confirm', confirm: 'Confirm',
      deleteWorkerBusy: 'Worker is still running; interrupt is not acknowledged',
      deleteWorkerBusyHint: 'Pause or restart the worker first and wait for the current turn to end; do not resubmit.',
      deleteSuccess: 'Worker deleted', actionFailed: 'Action failed', retry: 'Retry', working: 'Working…',
      toolsNote: 'Tool trimming follows shared workerToolPolicy.',
      roleplay: 'Roleplay (experimental)', roleplayEnabled: 'Enable roleplay', roleplayStyle: 'Character style',
      roleplayUnsupported: 'This service version does not support roleplay; restart the service to finish migration',
      roleplayEmptyHint: 'Enabled with empty style: nothing will be injected after saving',
      roleplayRuntimeHint: 'Takes effect on the next channel message; affects channel wording only, not thinking/tools/cards',
      roleplaySaved: 'Saved; effective after a session restart', roleplayReset: 'Reset',
      roleplaySave: 'Save', roleplayOn: 'On', roleplayOff: 'Off',
      sourceTemplate: 'Inherited from template', sourceNone: 'None',
      kindNormal: 'normal', kindHr: 'HR',
      started: 'started', ended: 'ended', exitReason: 'exit',
      statusIdle: 'idle', statusRunning: 'running', statusWaiting: 'waiting', statusAttention: 'attention', statusPaused: 'paused',
      exitTurnEnd: 'turn end', exitInterrupted: 'interrupted', exitDisposed: 'disposed', exitCrashed: 'crashed', exitRestarted: 'restarted',
      cardOpen: 'open', cardDone: 'done',
      periodTotal: 'total', periodDay: 'day', periodWeek: 'week', periodMonth: 'month',
      permCreateWorker: 'create worker', permInterruptOthers: 'interrupt others', permManageTemplates: 'manage templates',
      permManageHandoffs: 'manage handoffs', permArchiveChannel: 'archive channel', permInterruptChannel: 'interrupt channel',
      expensiveTurns: 'Most expensive turns (24h)', turn: 'Turn', contextTokens: 'Context',
      steps: 'Steps', coldMiss: 'Cold misses', reason: 'Reason', noCostTurns: 'No turns in the last 24h',
      reasonDeepContext: 'Deep context', reasonColdMiss: 'Cold pricing', reasonManySteps: 'Many steps',
      reasonOutputHeavy: 'Output heavy', reasonNormal: 'Normal',
      homeTitle: 'Workbench', homeRefresh: 'Refresh', homeShowArchived: 'Show archived', homeHideArchived: 'Hide archived',
      homeStats: 'Overview',
      homeProjects: 'Projects', homeWorkers: 'Workers', homeOpenCards: 'Open cards', homeMessagesToday: 'Messages today',
      homeArchivedProjects: 'Archived projects', continueLast: 'Continue last', continueLastHint: 'Back to the last channel',
      openProject: 'Open project', openBoard: 'Board', recentActivity: 'Recent activity', homeAlerts: 'Alerts',
      noAlerts: 'No alerts', noActivity: 'No activity', lastMessage: 'Last message', noMessages: 'No messages',
      homeNewProject: '＋ New project', serviceDegraded: 'Health check failed', generatedAt: 'Updated',
      homeLoading: 'Loading workbench…', homeError: 'Workbench failed to load',
      alertWorkerAttention: 'Worker needs attention', alertBudget: 'Budget exhausted', alertOverflow: 'Channel overflow archived',
      wikiTree: 'Wiki tree', wikiNewRoot: 'New root page', wikiNewChild: 'New child page', wikiMove: 'Move page',
      wikiMoveRoot: 'Move to root', wikiCreate: 'Create', wikiTitle: 'Title', wikiTarget: 'Parent page',
      wikiNoPages: 'No pages yet', wikiShowArchived: 'Show archived', wikiBreadcrumb: 'Wiki',
      wikiCollapse: 'Collapse tree', wikiExpand: 'Expand tree',
      templates: 'Worker templates', templatesHint: 'Templates define a worker’s skills, tools, permissions, and roleplay for this project.',
      newTemplate: '＋ New template', editTemplate: 'Edit template', templateSelectHint: 'Select a template on the left to edit.',
      noTemplates: 'No templates yet. Create one, or run seed-team to add the built-ins.',
      templateName: 'Template name', templateKind: 'Worker kind', templatePersona: 'Persona / role description',
      templatePreset: 'Preset', templateModel: 'Model', templateListen: 'Default listen level',
      templateBudget: 'Default budget (cents)', defaultBudgetTotal: 'Total (blank = unlimited)', defaultBudgetPerTask: 'Per task (blank = unlimited)',
      defaultBudgetPeriod: 'Period', templateSave: 'Save template', templateCreate: 'Create template', deleteTemplate: 'Delete template',
      deleteTemplateTitle: 'Delete template', deleteTemplateBody: 'Deleting a template only affects future hiring; existing workers stay unchanged.',
      templateSaved: 'Template saved', templateSkillsHint: 'Selected skills are copied to workers hired from this template and are prioritized in each dispatch prompt. Other available skills can still be loaded.',
      selectedSkillsMissing: 'Some selected skills are not in the catalog (values are kept; uncheck to remove).',
      skillsLibrary: 'Skill library', skillsLibraryHint: 'Project skills live in <projectRoot>/.dsh/skills and are editable here; global skills live in the DSH home and are read-only.',
      projectSkills: 'Project skills', globalSkills: 'Global skills (read-only)', noProjectSkills: 'No project skills yet.',
      noGlobalSkills: 'No global skills found.', addSkill: '＋ New skill', editSkill: 'Edit skill', deleteSkill: 'Delete skill',
      skillName: 'Skill name (kebab-case)', skillNameHint: 'Lowercase letters, digits, and hyphens, e.g. code-review; the name cannot be changed after creation.',
      skillDescription: 'Summary (for routing)', skillDescriptionHint: 'Say when this skill should be used, up to 500 characters.',
      skillWhenToUse: 'When to use (optional)', skillInstructions: 'Skill instructions',
      skillInstructionsHint: 'Written to SKILL.md as AI instructions; only add content you trust.',
      skillSave: 'Save skill', skillSaved: 'Skill saved', skillDeleted: 'Skill deleted', newSkill: 'New skill',
      skillRequired: 'Skill name, summary, and instructions are required; the name must be kebab-case.',
      templateDeleted: 'Template deleted',
      skillSourceProject: 'project', skillSourceGlobal: 'global', skillSourceMissing: 'missing',
      skillDeleteTitle: 'Delete skill', skillDeleteBody: 'Delete project skill “{name}”? Templates/workers that reference it keep the name and show it as missing.',
      projectSkillsRoot: 'Project skills root', globalSkillsRoot: 'Global skills root',
      toolsWhitelist: 'Whitelist mode (only checked tools are allowed)', toolsBlacklistHint: 'Blacklist mode: checked = allowed, unchecked = denied.',
      toolsWhitelistHint: 'Whitelist mode: only checked tools are allowed.', toolsScopeHint: 'Applies to iflow plugin tools only; DSH built-in tools (bash/read/write, etc.) remain governed by the preset.',
      permissionsDefault: 'Use defaults for this worker kind', permissionsDefaultHint: 'Normal workers can only manage handoffs by default; HR can create workers, interrupt others, manage templates, and archive/interrupt channels.',
      permissionsCustom: 'Custom permissions', permissionsCustomHint: 'Checked values explicitly override the defaults; turning custom off restores defaults on save.',
      templateRoleplayHint: 'Takes effect on the next channel message; affects channel wording only, not thinking/tools/cards.',
      selectedSkillsLabel: 'Selected skills', templateFormInvalid: 'Check the template name and budget fields (amounts must be non-negative integers)'
    }
  };
  var state = {
    locale: 'zh-CN', projects: [], projectsLoaded: false, projectsError: null,
    current: null, eventsAbort: null, channelPoll: null,
    channelMessages: [], channelHasOlder: false, channelLastSeq: 0,
    adminPoll: null, queuePoll: null, restartPoll: null,
    rail: null, railToken: 0, page: null, channel: null,
    shellDrawer: null, memberReturn: null, menuDocHandler: null,
    home: null, homeToken: 0, homeIncludeArchived: false, health: null,
    wikiExpanded: {}, wikiIncludeArchived: {}
  };
  try {
    var saved = localStorage.getItem('iflow.locale');
    if (saved && I18N[saved]) state.locale = saved;
    else if ((navigator.language || '').toLowerCase().indexOf('zh') !== 0) state.locale = 'en';
  } catch (e) { /* localStorage 不可用时用默认 */ }

  function t(key) { return (I18N[state.locale] || I18N['zh-CN'])[key] || key; }
  function $(id) { return document.getElementById(id); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function text(tag, value, className) {
    var el = document.createElement(tag);
    if (value !== undefined) el.textContent = value;
    if (className) el.className = className;
    return el;
  }
  function button(label, className, onClick) {
    var el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.className = className;
    el.addEventListener('click', onClick);
    return el;
  }
  /** 统一头像：姓名首字母 + 名字哈希到固定 6 色；24/32/48 三档。 */
  function avatarFor(name, size) {
    var label = String(name || '?').trim() || '?';
    var initial = label.charAt(0).toUpperCase();
    var hash = 0;
    for (var i = 0; i < label.length; i += 1) hash = (hash + label.charCodeAt(i)) % 6;
    var el = text('span', initial, 'avatar avatar-' + size + ' avatar-c' + (hash + 1));
    el.setAttribute('aria-hidden', 'true');
    if (name) el.title = name;
    return el;
  }
  function applyLabels() {
    var newProject = $('new-project');
    var newProjectLabel = newProject.querySelector('.btn-label');
    if (newProjectLabel) newProjectLabel.textContent = '＋ ' + t('newProject');
    else newProject.textContent = '＋ ' + t('newProject');
    $('nav-projects').textContent = t('navHome');
    $('nav-status').textContent = t('status');
    document.title = t('title');
    $('locale').value = state.locale;
  }
  function api(path, options) {
    options = options || {};
    options.credentials = 'same-origin';
    options.headers = Object.assign({ 'content-type': 'application/json' }, options.headers || {});
    return fetch(path, options).then(function (res) {
      return res.text().then(function (body) {
        var parsed = null;
        try { parsed = body ? JSON.parse(body) : null; } catch (e) { parsed = null; }
        if (!res.ok) {
          var message = parsed && parsed.error ? parsed.error.message : ('HTTP ' + res.status);
          var error = new Error(message);
          error.payload = parsed;
          throw error;
        }
        return parsed;
      });
    });
  }
  function setHealth() {
    var chip = $('health-chip');
    chip.className = 'chip';
    chip.textContent = '…';
    api('/v1/health').then(function (health) {
      chip.textContent = t('health') + ' · ok';
      chip.className = 'chip ok';
      chip.title = 'v' + health.version + ' · ' + health.schemaVersion;
    }).catch(function (error) {
      chip.textContent = t('error') + ': ' + error.message;
      chip.className = 'chip bad';
    });
  }
  function stopEvents() {
    if (state.eventsAbort) { state.eventsAbort.abort(); state.eventsAbort = null; }
  }
  /** 服务重启后的恢复探测（T8.5）：每 3 秒查一次 /v1/health，恢复即刷新页面。 */
  function stopRestartPoll() {
    if (state.restartPoll) { clearTimeout(state.restartPoll); state.restartPoll = null; }
  }
  function pollRestartHealth() {
    stopRestartPoll();
    state.restartPoll = setTimeout(function () {
      state.restartPoll = null;
      api('/v1/health').then(function () {
        location.reload();
      }).catch(function () {
        pollRestartHealth();
      });
    }, 3000);
  }
  /** 页面切换时统一清掉所有轮询/事件流与卡片抽屉（P5 T5.7）。 */
  function stopAllPolls() {
    stopEvents();
    stopChannelPoll();
    stopAdminPoll();
    stopQueuePoll();
    stopRestartPoll();
  }

  /**
   * 外壳模式：只有频道页锁高（data-route="channel"）。
   * 其它项目页保持文档滚动，但保留频道侧栏；全局页（项目列表/状态/新建）隐藏侧栏。
   */
  function setShell(mode, railVisible) {
    var body = document.body;
    if (mode === 'channel') body.dataset.route = 'channel';
    else body.removeAttribute('data-route');
    body.dataset.rail = railVisible ? 'on' : 'off';
    var view = $('view');
    if (view) view.className = mode === 'channel' ? 'view-chat' : '';
  }

  function focusables(root) {
    return Array.prototype.slice.call(root.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter(function (el) { return el.offsetParent !== null; });
  }
  function trapTab(event, root) {
    if (event.key !== 'Tab') return;
    var list = focusables(root);
    if (!list.length) return;
    var first = list[0];
    var last = list[list.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  /** <900 的左抽屉（项目栏 / 频道栏共用）：遮罩 + Esc + 焦点回触发按钮。 */
  function setShellInert(on, except) {
    var topbar = document.querySelector('.topbar');
    var view = $('view');
    var projectRail = $('project-rail');
    [topbar, view, projectRail].forEach(function (node) {
      if (!node || node === except || (except && node.contains(except))) return;
      node.inert = on;
    });
  }
  function openShellDrawer(id, trigger) {
    var el = $(id);
    if (!el) return;
    if (state.shellDrawer && state.shellDrawer.el !== el) closeShellDrawer(false);
    state.shellDrawer = { el: el, returnTo: trigger || document.activeElement };
    el.classList.add('open');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    setShellInert(true, el);
    var overlay = $('shell-overlay');
    if (overlay) overlay.hidden = false;
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
    if (window.matchMedia && window.matchMedia('(max-width: 899.98px)').matches) {
      // 等样式生效再移入焦点；同步 focus 会落在半隐藏的抽屉上。
      requestAnimationFrame(function () {
        if (!el.classList.contains('open')) return;
        var list = focusables(el);
        if (list.length) list[0].focus();
      });
    }
  }
  function closeShellDrawer(restore) {
    var current = state.shellDrawer;
    var overlay = $('shell-overlay');
    if (overlay) overlay.hidden = true;
    document.querySelectorAll('.topbar-burger[aria-expanded="true"]').forEach(function (buttonEl) {
      buttonEl.setAttribute('aria-expanded', 'false');
    });
    if (!current) return;
    current.el.classList.remove('open');
    current.el.removeAttribute('role');
    current.el.removeAttribute('aria-modal');
    setShellInert(false);
    state.shellDrawer = null;
    if (restore !== false && current.returnTo && current.returnTo.focus && document.body.contains(current.returnTo)) {
      current.returnTo.focus();
    }
  }
  $('open-project-rail').addEventListener('click', function (event) {
    openShellDrawer('project-rail', event.currentTarget);
  });
  $('open-channel-rail').addEventListener('click', function (event) {
    openShellDrawer('channel-rail', event.currentTarget);
  });
  $('close-project-rail').addEventListener('click', function () { closeShellDrawer(); });
  $('shell-overlay').addEventListener('click', function () { closeShellDrawer(); });
  // 这是 hash 路由 SPA：skip-link 不能用 href="#..."，否则 hashchange 会触发一次未知路由。
  var skipLink = document.querySelector('.skip-link');
  if (skipLink) skipLink.addEventListener('click', function () {
    var stream = $('message-stream');
    if (stream) {
      stream.focus();
      if (stream.scrollIntoView) stream.scrollIntoView({ block: 'nearest' });
      return;
    }
    var view = $('view');
    if (view) { view.tabIndex = -1; view.focus(); }
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') {
      if ($('member-drawer')) { closeMembersDrawer(); return; }
      if (state.shellDrawer) { closeShellDrawer(); return; }
      closeChatMenu();
      return;
    }
    if (event.key === 'Tab' && state.shellDrawer) trapTab(event, state.shellDrawer.el);
  });
  window.addEventListener('resize', function () {
    if (window.innerWidth >= 900) closeShellDrawer(false);
  });
  function renderProjects() {
    var list = $('project-list');
    clear(list);
    var stateEl = $('list-state');
    clear(stateEl);
    if (state.projectsError) {
      stateEl.appendChild(text('span', t('error') + ': ' + state.projectsError));
      stateEl.appendChild(button(t('retry'), 'mini', function () { loadProjects(); }));
    } else if (!state.projectsLoaded) {
      stateEl.textContent = t('loading');
    } else {
      stateEl.textContent = state.projects.length === 0 ? t('empty') : '';
    }
    state.projects.forEach(function (project) {
      var item = document.createElement('li');
      var link = document.createElement('a');
      link.href = '#/projects/' + encodeURIComponent(project.slug);
      link.title = project.name + ' · ' + project.slug;
      link.appendChild(text('span', (project.name || project.slug).charAt(0), 'p-icon'));
      link.appendChild(text('span', project.name + ' (' + project.slug + ')', 'p-name'));
      if (project.archivedAt) link.className = 'archived';
      if (state.current === project.slug) {
        link.className = (link.className ? link.className + ' ' : '') + 'active';
        link.setAttribute('aria-current', 'page');
      }
      item.appendChild(link);
      list.appendChild(item);
    });
  }
  function loadProjects() {
    state.projectsLoaded = false;
    state.projectsError = null;
    renderProjects();
    return api('/v1/projects?includeArchived=1').then(function (body) {
      state.projects = body.items || [];
      state.projectsLoaded = true;
      state.projectsError = null;
      renderProjects();
    }).catch(function (error) {
      state.projectsLoaded = true;
      state.projectsError = error.message;
      renderProjects();
    });
  }
  function card(title) {
    var section = document.createElement('section');
    section.className = 'card';
    section.appendChild(text('h2', title));
    return section;
  }
  function dl(entries) {
    var list = document.createElement('dl');
    entries.forEach(function (entry) {
      list.appendChild(text('dt', entry[0]));
      list.appendChild(text('dd', String(entry[1])));
    });
    return list;
  }
  function renderNewProject() {
    stopEvents();
    stopChannelPoll();
    state.current = null;
    state.page = null;
    state.rail = null;
    state.channel = null;
    setShell('global', false);
    clear($('channel-rail'));
    renderProjects();
    var view = $('view');
    clear(view);
    var section = card(t('newProject'));
    var form = document.createElement('form');
    form.className = 'stack';
    var slugLabel = document.createElement('label');
    slugLabel.appendChild(text('span', t('slug')));
    var slug = document.createElement('input');
    slug.name = 'slug';
    slug.pattern = '[a-z0-9][a-z0-9-]{1,62}';
    slug.required = true;
    slugLabel.appendChild(slug);
    var nameLabel = document.createElement('label');
    nameLabel.appendChild(text('span', t('name')));
    var name = document.createElement('input');
    name.name = 'name';
    name.required = true;
    nameLabel.appendChild(name);
    var row = document.createElement('div');
    row.className = 'row';
    var submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'primary';
    submit.textContent = t('create');
    var cancel = button(t('cancel'), 'ghost', function () { location.hash = '#/projects'; });
    row.appendChild(submit);
    row.appendChild(cancel);
    var errorEl = text('p', '', 'error');
    form.appendChild(slugLabel);
    form.appendChild(nameLabel);
    form.appendChild(row);
    form.appendChild(errorEl);
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      errorEl.textContent = '';
      api('/v1/projects', { method: 'POST', body: JSON.stringify({ slug: slug.value.trim(), name: name.value.trim() }) })
        .then(function (project) { location.hash = '#/projects/' + encodeURIComponent(project.slug); loadProjects(); })
        .catch(function (error) { errorEl.textContent = error.message; });
    });
    section.appendChild(form);
    view.appendChild(section);
  }
  function appendEvent(line) {
    var list = $('event-list');
    if (!list) return;
    var li = document.createElement('li');
    li.appendChild(text('span', '#' + line.seq, 'seq'));
    li.appendChild(text('span', line.type));
    list.appendChild(li);
    while (list.children.length > 50) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
  }
  function subscribeEvents(slug) {
    stopEvents();
    var controller = new AbortController();
    state.eventsAbort = controller;
    fetch('/v1/projects/' + encodeURIComponent(slug) + '/events?since=0', { signal: controller.signal, credentials: 'same-origin' })
      .then(function (response) {
        var reader = response.body.getReader();
        var decoder = new TextDecoder();
        var buffer = '';
        function pump() {
          return reader.read().then(function (chunk) {
            if (chunk.done) return;
            buffer += decoder.decode(chunk.value, { stream: true });
            var index = buffer.indexOf('\\n');
            while (index >= 0) {
              var raw = buffer.slice(0, index).trim();
              buffer = buffer.slice(index + 1);
              if (raw) {
                try {
                  var line = JSON.parse(raw);
                  if (!line.heartbeat) appendEvent(line);
                } catch (e) { /* 忽略坏行 */ }
              }
              index = buffer.indexOf('\\n');
            }
            return pump();
          });
        }
        return pump();
      })
      .catch(function () { /* 导航或断线：静默 */ });
  }
`;
