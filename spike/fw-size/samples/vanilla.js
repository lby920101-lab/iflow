/* 单屏体积样本：vanilla DOM（与当前 UI 的写法一致：createElement + 整块重建）。 */
(function () {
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
  function el(tag, className, content) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }
  function messageNode(message) {
    var row = el('div', 'msg');
    var body = el('div', 'msg-body');
    var head = el('div', 'msg-head');
    head.appendChild(el('span', 'msg-sender', message.sender));
    head.appendChild(el('span', 'msg-time', message.time));
    body.appendChild(head);
    body.appendChild(el('div', 'msg-text', message.body));
    row.appendChild(el('div', 'msg-avatar', message.sender.charAt(0)));
    row.appendChild(body);
    return row;
  }
  function render() {
    root.textContent = '';
    var chat = el('div', 'chat');
    var head = el('header', 'chat-head');
    head.appendChild(el('h2', 'chat-title', '# ui-redesign'));
    head.appendChild(el('span', 'chat-topic', '工作台 UI 重做设计与计划 · 3 成员'));
    chat.appendChild(head);
    var stream = el('div', 'msg-stream');
    stream.appendChild(el('div', 'day-divider', '今天'));
    messages.forEach(function (message) { stream.appendChild(messageNode(message)); });
    chat.appendChild(stream);
    var composer = el('div', 'composer');
    var input = el('textarea', 'composer-input');
    input.rows = 1;
    input.placeholder = '发消息…（Enter 发送）';
    var send = el('button', 'primary', '发送');
    send.addEventListener('click', function () {
      var value = input.value.trim();
      if (!value) return;
      messages.push({ id: messages.length + 1, sender: '83584', time: '22:59', body: value });
      render();
    });
    composer.appendChild(input);
    composer.appendChild(send);
    chat.appendChild(composer);
    root.appendChild(chat);
  }
  render();
})();
