/* 单屏体积样本：Preact + htm（无构建、无 eval；htm 用嵌套数组编译模板）。 */
(function () {
  var html = htm.bind(preact.h);
  var root = document.getElementById('app');
  var senders = ['83584', 'dev'];
  var messages = [];
  for (var i = 1; i <= 20; i += 1) {
    messages.push({
      id: i,
      sender: senders[i % 2],
      time: '22:' + ('0' + ((i * 2) % 60)).slice(-2),
      body: '第 ' + i + ' 条消息：把 UI 重做的验收清单再过一遍。',
    });
  }
  function Message(props) {
    var message = props.message;
    return html`<div class="msg">
      <div class="msg-avatar">${message.sender.charAt(0)}</div>
      <div class="msg-body">
        <div class="msg-head"><span class="msg-sender">${message.sender}</span><span class="msg-time">${message.time}</span></div>
        <div class="msg-text">${message.body}</div>
      </div>
    </div>`;
  }
  function App(props) {
    return html`<div class="chat">
      <header class="chat-head">
        <h2 class="chat-title"># ui-redesign</h2>
        <span class="chat-topic">工作台 UI 重做设计与计划 · 3 成员</span>
      </header>
      <div class="msg-stream">
        <div class="day-divider">今天</div>
        ${props.messages.map(function (message) { return html`<${Message} key=${message.id} message=${message} />`; })}
      </div>
      <div class="composer">
        <textarea class="composer-input" rows="1" placeholder="发消息…（Enter 发送）" onInput=${props.onDraft} value=${props.draft}></textarea>
        <button class="primary" onClick=${props.onSend}>发送</button>
      </div>
    </div>`;
  }
  var draft = '';
  function render() {
    preact.render(html`<${App} messages=${messages} draft=${draft} onDraft=${function (event) { draft = event.target.value; }} onSend=${send} />`, root);
  }
  function send() {
    var value = draft.trim();
    if (!value) return;
    messages.push({ id: messages.length + 1, sender: '83584', time: '22:59', body: value });
    draft = '';
    render();
  }
  render();
})();
