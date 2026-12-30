'use strict';
const vscode = acquireVsCodeApi();
const msgs = document.getElementById('msgs');
const input = document.getElementById('input');
const sendBtn = document.getElementById('sendBtn');
const stopBtn = document.getElementById('stopBtn');
const status = document.getElementById('status');
let partialEl = null;

// All message text goes through textContent: agent output is untrusted markup-wise.
function add(role, text) {
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  el.textContent = text;
  msgs.appendChild(el);
  msgs.scrollTop = msgs.scrollHeight;
  return el;
}

function setBusy(busy) {
  sendBtn.disabled = busy;
  stopBtn.hidden = !busy;
  status.textContent = busy ? '运行中…' : '';
  if (!busy) partialEl = null;
}

sendBtn.addEventListener('click', () => {
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  vscode.postMessage({ type: 'send', text });
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendBtn.click(); }
});
stopBtn.addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
document.getElementById('newBtn').addEventListener('click', () => vscode.postMessage({ type: 'new' }));

window.addEventListener('message', (e) => {
  const m = e.data || {};
  if (m.type === 'state') {
    document.getElementById('who').textContent =
      'Muse Bridge' + (m.agent ? ' · ' + m.agent : '') + (m.sessionId ? ' · 会话 ' + String(m.sessionId).slice(0, 8) : '');
    if (!m.hasKey || !m.origin) {
      msgs.replaceChildren();
      const el = add('notice', '还没配置。点下面按钮填 bridge 地址和 agent 密钥（设置 → Agent 接入 → 生成）。');
      const b = document.createElement('button');
      b.textContent = '配置密钥';
      b.addEventListener('click', () => vscode.postMessage({ type: 'setKey' }));
      el.appendChild(document.createElement('br'));
      el.appendChild(b);
    }
    setBusy(!!m.sending);
  } else if (m.type === 'history') {
    msgs.replaceChildren();
    for (const x of m.messages || []) add(x.role === 'user' ? 'user' : 'assistant', x.text || '');
  } else if (m.type === 'user') { partialEl = null; add('user', m.text); }
  else if (m.type === 'partial') {
    if (!partialEl) partialEl = add('assistant partial', m.text);
    else { partialEl.textContent = m.text; msgs.scrollTop = msgs.scrollHeight; }
  } else if (m.type === 'assistant') {
    if (partialEl) { partialEl.textContent = m.text; partialEl.className = 'msg assistant'; partialEl = null; }
    else add('assistant', m.text);
  } else if (m.type === 'error') add('error', m.text);
  else if (m.type === 'notice') add('notice', m.text);
  else if (m.type === 'busy') setBusy(!!m.busy);
});

vscode.postMessage({ type: 'ready' });
