// @iflow/plugin 的浏览器侧"半身"：手写注册 wrapper，不需要构建。
// 契约见 doc/p0/dsh-client-api.md §1–§2；id 必须等于包名。
//
// P8 T8.4：侧栏按钮不再是 alert 占位，而是普通链接：
// 宿主 `GET /iflow/open` 302 到服务工作台（一次性 token，no-store），
// 服务未就绪时该路由返回可操作提示页；宿主没有 webServer 时保持链接，
// 文案提示改用 `/iflow status` 获取链接（不阻断插件加载）。
window.__ModuleLoader__.load({
  id: '@iflow/plugin',
  factory: (require) => {
    const React = require('react');

    // 只依赖 slots：不要求会话存在，侧栏底部就能出现入口。
    const inject = ['slots'];

    function IflowEntry() {
      const onClick = () => {
        // 保留可识别痕迹（V1.3 验收：点击必须能在 console 看到）。
        console.info('[iflow] entry clicked (open workbench via /iflow/open)');
      };
      return React.createElement(
        'a',
        {
          href: '/iflow/open',
          target: '_blank',
          rel: 'noreferrer',
          onClick,
          title: '打开 iflow 工作台（打不开时在聊天里执行 /iflow status 获取链接）',
          'aria-label': 'iflow',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '4px 10px',
            fontSize: '12px',
            lineHeight: 1.4,
            borderRadius: '6px',
            border: '1px solid currentColor',
            color: 'inherit',
            cursor: 'pointer',
            opacity: 0.85,
            textDecoration: 'none',
          },
        },
        'iflow',
      );
    }

    function apply(ctx) {
      ctx.slots.inject('sidebar.footer.action', () =>
        ctx.slots.register(
          {
            name: 'sidebar.footer.action',
            id: 'iflow-entry',
            order: 100,
          },
          IflowEntry,
        ),
      );
    }

    return { apply, inject };
  },
});
