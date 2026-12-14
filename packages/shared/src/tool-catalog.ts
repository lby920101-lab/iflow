/**
 * iflow 插件工具目录（给模板 UI 用）。
 *
 * 只收 worker 能调用、且 `isWorkerToolAllowed` 会真正检查的 iflow 工具；
 * DSH 内置工具与 human_* 操作者工具不在 allow/deny 的作用域内，故不列出。
 * 这份目录只用于展示可勾选项，执行层仍以 `worker.tools` 的 allow/deny 为准。
 */
export interface IflowToolGroup {
  id: string;
  tools: readonly string[];
}

export const IFLOW_TOOL_GROUPS: readonly IflowToolGroup[] = [
  {
    id: 'worker',
    tools: [
      'worker_list',
      'worker_get',
      'worker_create',
      'worker_update',
      'worker_interrupt',
      'worker_restart',
      'worker_stop',
      'worker_start',
      'worker_budget_set',
      'worker_wait',
    ],
  },
  {
    id: 'template',
    tools: [
      'template_list',
      'template_get',
      'template_create',
      'template_update',
      'template_delete',
      'template_from_worker',
    ],
  },
  {
    id: 'channel',
    tools: [
      'channel_create',
      'channel_add_member',
      'channel_list',
      'channel_archive',
      'channel_interrupt',
      'channel_set_listen_level',
      'message_send',
      'message_search',
      'message_subscribe',
    ],
  },
  {
    id: 'board',
    tools: [
      'board_create',
      'board_list',
      'board_add_card',
      'board_update_card',
      'board_submit_card',
      'board_review_card',
      'board_move_card',
    ],
  },
  {
    id: 'wiki',
    tools: ['wiki_create_page', 'wiki_update_page', 'wiki_read_page', 'wiki_search'],
  },
  {
    id: 'handoff',
    tools: ['handoff_create', 'handoff_list'],
  },
];

export const IFLOW_TOOL_NAMES: readonly string[] = IFLOW_TOOL_GROUPS.flatMap((group) => group.tools);

export function isKnownIflowTool(name: string): boolean {
  return IFLOW_TOOL_NAMES.includes(name);
}
