/* 单屏体积样本：React 18 + react-dom（createElement，无 JSX = 零构建写法）。 */
(function () {
  var h = React.createElement;
  var senders = ['83584', 'dev'];
  var initial = [];
  for (var i = 1; i <= 20; i += 1) {
    initial.push({
      id: i,
      sender: senders[i % 2],
      time: '22:' + ('0' + ((i * 2) % 60)).slice(-2),
      body: '第 ' + i + ' 条消息：把 UI 重做的验收清单再过一遍。',
    });
  }
  function Message(props) {
    var message = props.message;
    return h('div', { className: 'msg' },
      h('div', { className: 'msg-avatar' }, message.sender.charAt(0)),
      h('div', { className: 'msg-body' },
        h('div', { className: 'msg-head' },
          h('span', { className: 'msg-sender' }, message.sender),
          h('span', { className: 'msg-time' }, message.time)),
        h('div', { className: 'msg-text' }, message.body)));
  }
  function App() {
    var messagesState = React.useState(initial);
    var draftState = React.useState('');
    var messages = messagesState[0];
    var setMessages = messagesState[1];
    var draft = draftState[0];
    var setDraft = draftState[1];
    function send() {
      var value = draft.trim();
      if (!value) return;
      setMessages(messages.concat([{ id: messages.length + 1, sender: '83584', time: '22:59', body: value }]));
      setDraft('');
    }
    return h('div', { className: 'chat' },
      h('header', { className: 'chat-head' },
        h('h2', { className: 'chat-title' }, '# ui-redesign'),
        h('span', { className: 'chat-topic' }, '工作台 UI 重做设计与计划 · 3 成员')),
      h('div', { className: 'msg-stream' },
        h('div', { className: 'day-divider' }, '今天'),
        messages.map(function (message) { return h(Message, { key: message.id, message: message }); })),
      h('div', { className: 'composer' },
        h('textarea', {
          className: 'composer-input', rows: 1, value: draft, placeholder: '发消息…（Enter 发送）',
          onChange: function (event) { setDraft(event.target.value); },
        }),
        h('button', { className: 'primary', onClick: send }, '发送')));
  }
  ReactDOM.createRoot(document.getElementById('app')).render(h(App));
})();
