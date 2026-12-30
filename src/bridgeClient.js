'use strict';
// Pure bridge agent-API client: no vscode dependency, unit-testable with a mock fetch.
//
// Wire format (bridge manual, api chapter):
//   POST {origin}/agent/v1/<op>   Authorization: Bearer <bak_ key>   JSON body = op args
//   -> { ok: true, op, data }  |  { ok: false, error: { code, message, hint? } }
// Slow ops may return HTTP 200 early and write keepalive whitespace before the JSON,
// and errors then also arrive as 200 + ok:false. Always judge by the body's ok field.

class BridgeError extends Error {
  constructor(code, message, hint) {
    super(message || code);
    this.name = 'BridgeError';
    this.code = code || 'failed';
    if (hint) this.hint = hint;
  }
}

// Validate + normalize a user-supplied origin. https everywhere except loopback,
// so the agent key never travels in cleartext to a remote host.
function normalizeOrigin(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) throw new BridgeError('bad_args', 'Bridge 地址还没填（设置 museBridge.origin）');
  let u;
  try { u = new URL(s); } catch { throw new BridgeError('bad_args', `Bridge 地址不是合法 URL：${s}`); }
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) {
    throw new BridgeError('bad_args', 'Bridge 地址要用 https（http 只允许 localhost），免得密钥明文传输');
  }
  if (u.username || u.password) throw new BridgeError('bad_args', 'Bridge 地址里不要带用户名/密码');
  return u.origin + (u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, ''));
}

function createClient({ origin, key, fetchImpl, timeoutMs = 30000 } = {}) {
  const base = normalizeOrigin(origin);
  if (!key || typeof key !== 'string') throw new BridgeError('unauthorized', '还没设置 agent 密钥');
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new BridgeError('unavailable', '当前环境没有 fetch');

  async function call(op, args = {}, opts = {}) {
    const waitMs = opts.timeoutMs != null ? opts.timeoutMs : timeoutMs;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Error('timeout')), waitMs);
    // Caller cancellation (dispose / stop button) aborts the HTTP wait only;
    // it does not stop the turn on the server (that is chat.stop).
    const onAbort = () => ctl.abort(opts.signal.reason);
    if (opts.signal) {
      if (opts.signal.aborted) { clearTimeout(timer); throw new BridgeError('aborted', '已取消等待'); }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    // Timeout/abort must cover reading the body too: slow ops return 200 +
    // keepalive whitespace first, so most of the wait is in res.text().
    let res, text;
    try {
      res = await doFetch(`${base}/agent/v1/${encodeURIComponent(op)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(args || {}),
        signal: ctl.signal,
        redirect: 'error', // never follow a redirect with the key attached
      });
      text = await res.text();
    } catch (e) {
      if (opts.signal && opts.signal.aborted) throw new BridgeError('aborted', '已取消等待');
      if (ctl.signal.aborted) throw new BridgeError('timeout', `等 bridge 回应超时（${Math.round(waitMs / 1000)} 秒）`, '对话可能还在服务器上跑，去 bridge 网页确认，稍后再继续等');
      throw new BridgeError('unavailable', `连不上 bridge：${(e && e.message) || e}`, '检查地址与网络');
    } finally {
      clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
    }
    let json = null;
    try { json = JSON.parse(text); } catch { /* keepalive whitespace is legal JSON padding; anything else is not JSON */ }
    if (!json || typeof json.ok !== 'boolean') {
      throw new BridgeError(res.status === 401 ? 'unauthorized' : 'failed',
        `bridge 回应看不懂（HTTP ${res.status}）`, '地址是不是 bridge 的地址？');
    }
    if (!json.ok) {
      const err = json.error || {};
      throw new BridgeError(err.code || 'failed', err.message || `操作失败（HTTP ${res.status}）`, err.hint);
    }
    return json.data || {};
  }

  const agentArg = (agent) => (agent && agent !== 'claude' ? { agent } : {});

  return {
    origin: base,
    call,
    whoami: (opts) => call('whoami', {}, opts),
    projects: (opts) => call('projects.list', {}, opts),
    sessions: (agent, limit, opts) => call('sessions.list', { ...agentArg(agent), limit: limit || 30 }, opts),
    readSession: (agent, sessionId, limit, opts) =>
      call('sessions.read', { ...agentArg(agent), sessionId, limit: limit || 20 }, opts),
    stop: (agent, sessionId, opts) => call('chat.stop', { ...agentArg(agent), sessionId }, opts),

    // Send one message, then poll chat.wait until the turn settles.
    // chat.send is NOT idempotent: if it fails in flight we surface the error and
    // never auto-retry, so a message can't be delivered twice silently.
    async sendAndWait({ agent, message, sessionId, project, onEvent, signal, pollSeconds = 25, maxWaitSeconds = 1800 } = {}) {
      const args = { ...agentArg(agent), message, wait: 0 };
      if (sessionId) args.sessionId = sessionId;
      if (project && !sessionId) args.project = project;
      let data = await call('chat.send', args, { signal, timeoutMs: 120000 });
      const sid = data.sessionId || sessionId;
      if (onEvent) onEvent({ type: 'sent', sessionId: sid, status: data.status });
      const deadline = Date.now() + maxWaitSeconds * 1000;
      while (data.status === 'running' || data.status === 'queued' || data.status === 'steered') {
        if (signal && signal.aborted) throw new BridgeError('aborted', '已取消等待（服务器上的对话没停）');
        if (Date.now() > deadline) {
          return { ...data, sessionId: sid, status: 'running', note: '等太久了，先停在这里；对话还在服务器上跑' };
        }
        // chat.wait is a read: a network blip shouldn't abandon the turn.
        // Retry transient failures a few times (chat.send above never retries).
        for (let attempt = 1; ; attempt++) {
          try {
            data = await call('chat.wait',
              { ...agentArg(agent), sessionId: sid, timeout: pollSeconds },
              { signal, timeoutMs: (pollSeconds + 30) * 1000 });
            break;
          } catch (e) {
            const transient = e instanceof BridgeError && (e.code === 'unavailable' || e.code === 'timeout');
            if (!transient || attempt >= 3 || (signal && signal.aborted)) throw e;
            await new Promise((r) => setTimeout(r, 2000 * attempt));
          }
        }
        if (onEvent) onEvent({ type: 'progress', sessionId: sid, status: data.status, partial: data.partial, pending: data.pending });
      }
      return { ...data, sessionId: sid };
    },
  };
}

module.exports = { createClient, normalizeOrigin, BridgeError };
