// @iflow/plugin 的浏览器侧"半身"：手写注册 wrapper，不需要构建。
// 契约见 doc/p0/dsh-client-api.md §1–§2；id 必须等于包名。
window.__ModuleLoader__.load({
  id: '@iflow/plugin',
  factory: (require) => {
    const React = require('react');

    // 只依赖 slots：不要求会话存在，侧栏底部就能出现入口。
    const inject = ['slots'];

    function IflowEntry() {
      const onClick = () => {
        // V1.3 验收：点击必须产生可识别痕迹（浏览器 console + 可见提示）。
        console.info('[iflow] entry clicked (P0 placeholder, no service dependency)');
        window.alert(
          'iflow 0.1.0 · P0 入口已触发\n\n' +
            '插件已加载、命令已注册、客户端入口已挂载。\n' +
            '服务托管的工作台（127.0.0.1 随机端口 + 本地 token）将在 P1 接管这个按钮。',
        );
      };
      return React.createElement(
        'button',
        {
          type: 'button',
          onClick,
          title: 'iflow 工作台入口（P0 占位）',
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
            background: 'transparent',
            color: 'inherit',
            cursor: 'pointer',
            opacity: 0.85,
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
