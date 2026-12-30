'use strict';
const vscode = require('vscode');
const crypto = require('crypto');
const { createClient, BridgeError } = require('./bridgeClient');

const KEY_SECRET = 'museBridge.agentKey';
const MAX_SELECTION_CHARS = 60000; // chat.send caps at 100k; leave room for the prompt around it

let provider = null;

function config() {
  const c = vscode.workspace.getConfiguration('museBridge');
  return { origin: c.get('origin') || '', agent: c.get('agent') || 'claude', project: c.get('project') || '' };
}

// The secret stores {key, origin} together: if the effective origin ever
// differs from the one the key was saved for (e.g. a workspace setting),
// refuse to send rather than leak the key + code to another host.
async function getClient(context) {
  const raw = await context.secrets.get(KEY_SECRET);
  if (!raw) throw new BridgeError('unauthorized', '还没设置 agent 密钥', '运行命令「Muse Bridge: Set Agent Key」');
  let key = raw, savedOrigin = null;
  try { const j = JSON.parse(raw); if (j && j.key) { key = j.key; savedOrigin = j.origin || null; } } catch { /* plain key from an older build */ }
  const client = createClient({ origin: config().origin, key });
  if (savedOrigin && client.origin !== savedOrigin) {
    throw new BridgeError('forbidden', `bridge 地址变了（密钥是给 ${savedOrigin} 的，现在是 ${client.origin}），拒绝发送`, '确认无误后重新运行「Muse Bridge: Set Agent Key」');
  }
  return client;
}

function errText(e) {
  if (e instanceof BridgeError) return e.hint ? `${e.message}\n${e.hint}` : e.message;
  return String((e && e.message) || e);
}

// Selection -> fenced block with file/line context. The fence grows past any
// backtick run inside the selection so the code can't break out of the block.
function selectionMessage(editor, prompt) {
  const doc = editor.document;
  const sel = editor.selection;
  let text = doc.getText(sel);
  let truncated = false;
  if (text.length > MAX_SELECTION_CHARS) { text = text.slice(0, MAX_SELECTION_CHARS); truncated = true; }
  const rel = vscode.workspace.asRelativePath(doc.uri, false).replace(/[\u0000-\u001f`]/g, ' ');
  const lines = sel.start.line === sel.end.line
    ? `第 ${sel.start.line + 1} 行`
    : `第 ${sel.start.line + 1}–${sel.end.line + 1} 行`;
  const longestRun = Math.max(0, ...(text.match(/`+/g) || []).map((s) => s.length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  const head = prompt && prompt.trim() ? prompt.trim() + '\n\n' : '';
  return `${head}文件 ${rel}（${lines}）：\n${fence}${doc.languageId}\n${text}\n${fence}` +
    (truncated ? `\n（选区太长，只发了前 ${MAX_SELECTION_CHARS} 字）` : '');
}

class ChatProvider {
  constructor(context) {
    this.context = context;
    this.view = null;
    const saved = context.workspaceState.get('museBridge.sessionId');
    this.sessionId = saved && typeof saved === 'object' && saved.agent === config().agent ? saved.id : null;
    this.sending = false;
    this.abort = null;
    this.gen = 0; // bumped on send/newSession; stale callbacks check it
  }

  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((msg) => this.onMessage(msg));
    view.onDidDispose(() => { if (this.abort) this.abort.abort(); this.view = null; });
    this.pushState();
  }

  html(webview) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.js'));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'main.css'));
    return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${style}"></head><body>
<div id="bar"><span id="who">Muse Bridge</span><span id="status"></span>
<button id="newBtn" title="新会话">＋ 新会话</button></div>
<div id="msgs"></div>
<div id="composer"><textarea id="input" rows="3" placeholder="给 bridge 上的 agent 发消息…（Enter 发送，Shift+Enter 换行）"></textarea>
<div id="row"><button id="sendBtn">发送</button><button id="stopBtn" hidden>停止</button></div></div>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
  }

  post(msg) { if (this.view) this.view.webview.postMessage(msg); }

  async pushState() {
    const { origin, agent } = config();
    const hasKey = !!(await this.context.secrets.get(KEY_SECRET));
    this.post({ type: 'state', origin, agent, hasKey, sessionId: this.sessionId, sending: this.sending });
  }

  async loadHistory() {
    const client = await getClient(this.context);
    const data = await client.readSession(config().agent, this.sessionId, 20);
    const msgs = (data.messages || []).map((m) => ({ role: m.role, text: m.text || '' }));
    this.post({ type: 'history', messages: msgs });
  }

  async onMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'ready') { await this.pushState(); if (this.sessionId) this.loadHistory().catch((e) => this.post({ type: 'error', text: errText(e) })); }
    else if (msg.type === 'send') await this.send(String(msg.text || ''));
    else if (msg.type === 'new') await this.newSession();
    else if (msg.type === 'stop') await this.stop();
    else if (msg.type === 'setKey') await vscode.commands.executeCommand('museBridge.setKey');
  }

  async newSession() {
    this.gen++;
    if (this.abort) this.abort.abort();
    this.sessionId = null;
    await this.context.workspaceState.update('museBridge.sessionId', undefined);
    this.post({ type: 'history', messages: [] });
    await this.pushState();
  }

  async stop() {
    if (!this.sessionId) { // first turn still in flight: at least stop waiting
      if (this.abort) this.abort.abort();
      this.post({ type: 'notice', text: '已停止等待（会话还没建起来，服务器上可能还在跑）' });
      return;
    }
    try {
      const client = await getClient(this.context);
      await client.stop(config().agent, this.sessionId);
      this.post({ type: 'notice', text: '已请求停止这一轮' });
      // Let the in-flight chat.wait settle so the final state lands in the panel.
    } catch (e) {
      this.post({ type: 'error', text: errText(e) });
      if (this.abort) this.abort.abort();
    }
  }

  // One send at a time: a second click while waiting must not double-send.
  async send(text) {
    const message = text.trim();
    if (!message) return;
    if (this.sending) { this.post({ type: 'notice', text: '上一轮还没结束，这条没发。等它结束或先停止。' }); return; }
    this.sending = true;
    const gen = ++this.gen;
    this.abort = new AbortController();
    this.post({ type: 'user', text: message });
    this.post({ type: 'busy', busy: true });
    try {
      const client = await getClient(this.context);
      const { agent, project } = config();
      const result = await client.sendAndWait({
        agent, message, sessionId: this.sessionId || undefined, project: project || undefined,
        signal: this.abort.signal,
        onEvent: (ev) => {
          if (gen !== this.gen) return; // superseded by newSession / a newer send
          if (ev.sessionId && ev.sessionId !== this.sessionId) {
            this.sessionId = ev.sessionId;
            this.context.workspaceState.update('museBridge.sessionId', { id: ev.sessionId, agent });
          }
          if (ev.type === 'progress' && ev.partial) this.post({ type: 'partial', text: ev.partial });
        },
      });
      if (gen !== this.gen) return;
      if (result.sessionId) {
        this.sessionId = result.sessionId;
        await this.context.workspaceState.update('museBridge.sessionId', { id: result.sessionId, agent });
      }
      if (result.status === 'done' || result.status === 'idle') {
        this.post({ type: 'assistant', text: result.reply || '（没有文字回复）' });
      } else if (result.status === 'needs_input') {
        const pend = (result.pending || []).map((p) => p.title || p.question || p.kind || '等待回答').join('；');
        this.post({ type: 'assistant', text: `${result.partial || ''}\n\n⏸ 在等你回答：${pend}\n（MVP 先去 bridge 网页里答，答完在这里继续发消息）` });
      } else if (result.status === 'error') {
        this.post({ type: 'error', text: result.error || '这一轮出错了' });
      } else {
        this.post({ type: 'notice', text: `状态：${result.status || '未知'}${result.note ? '。' + result.note : ''}` });
        if (result.partial) this.post({ type: 'assistant', text: result.partial });
      }
    } catch (e) {
      if (!(e instanceof BridgeError && e.code === 'aborted')) this.post({ type: 'error', text: errText(e) });
    } finally {
      this.sending = false;
      this.abort = null;
      this.post({ type: 'busy', busy: false });
      await this.pushState();
    }
  }
}

function activate(context) {
  provider = new ChatProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('museBridge.chat', provider),

    vscode.commands.registerCommand('museBridge.setKey', async () => {
      const { origin } = config();
      if (!origin) {
        const url = await vscode.window.showInputBox({
          prompt: 'Bridge 地址（https://…）', placeHolder: 'https://bridge.example.com', ignoreFocusOut: true,
        });
        if (!url) return;
        await vscode.workspace.getConfiguration('museBridge').update('origin', url.trim(), vscode.ConfigurationTarget.Global);
      }
      const key = await vscode.window.showInputBox({
        prompt: 'Agent 密钥（bridge 设置 → Agent 接入 → 生成，bak_ 开头）',
        password: true, ignoreFocusOut: true,
        validateInput: (v) => (v && v.trim().length >= 8 ? null : '密钥太短'),
      });
      if (!key) return;
      const { normalizeOrigin } = require('./bridgeClient');
      await context.secrets.store(KEY_SECRET, JSON.stringify({ key: key.trim(), origin: normalizeOrigin(config().origin) }));
      try {
        const client = await getClient(context);
        const me = await client.whoami();
        const agents = ((me.you && me.you.agents) || []).map((a) => (typeof a === 'string' ? a : a.name || a.id)).filter(Boolean);
        vscode.window.showInformationMessage(`Muse Bridge 已连接${agents.length ? '，可用 agent：' + agents.join('、') : ''}`);
      } catch (e) {
        vscode.window.showWarningMessage(`密钥已存，但连接测试失败：${errText(e)}`);
      }
      await provider.pushState();
    }),

    vscode.commands.registerCommand('museBridge.clearKey', async () => {
      await context.secrets.delete(KEY_SECRET);
      vscode.window.showInformationMessage('Muse Bridge 密钥已清除');
      await provider.pushState();
    }),

    vscode.commands.registerCommand('museBridge.testConnection', async () => {
      try {
        const client = await getClient(context);
        const me = await client.whoami();
        vscode.window.showInformationMessage(`连接正常：${client.origin}（bridge ${me.server && me.server.version || ''}）`);
      } catch (e) { vscode.window.showErrorMessage(errText(e)); }
    }),

    vscode.commands.registerCommand('museBridge.sendSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) {
        vscode.window.showWarningMessage('先在编辑器里选中一段代码');
        return;
      }
      const prompt = await vscode.window.showInputBox({
        prompt: '想让 agent 对这段代码做什么？（可留空）', placeHolder: '比如：解释这段代码 / 找 bug / 重构', ignoreFocusOut: true,
      });
      if (prompt === undefined) return; // Esc = cancel, send nothing
      await vscode.commands.executeCommand('museBridge.chat.focus');
      await provider.send(selectionMessage(editor, prompt));
    }),

    vscode.commands.registerCommand('museBridge.newSession', () => provider.newSession()),
    vscode.commands.registerCommand('museBridge.stop', () => provider.stop()),
  );
}

function deactivate() { if (provider && provider.abort) provider.abort.abort(); }

module.exports = { activate, deactivate, selectionMessage };
