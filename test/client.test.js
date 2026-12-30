'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createClient, normalizeOrigin, BridgeError } = require('../src/bridgeClient');

const okRes = (data, status = 200) => ({ status, text: async () => JSON.stringify({ ok: true, op: 'x', data }) });
const errRes = (code, message, status = 200) => ({ status, text: async () => JSON.stringify({ ok: false, error: { code, message } }) });

test('normalizeOrigin: https ok, http remote rejected, loopback http ok, creds rejected', () => {
  assert.equal(normalizeOrigin('https://bridge.example.com/'), 'https://bridge.example.com');
  assert.equal(normalizeOrigin('http://127.0.0.1:8787'), 'http://127.0.0.1:8787');
  assert.throws(() => normalizeOrigin('http://bridge.example.com'), /https/);
  assert.throws(() => normalizeOrigin('https://user:pw@bridge.example.com'), /用户名/);
  assert.throws(() => normalizeOrigin(''), BridgeError);
  assert.throws(() => normalizeOrigin('not a url'), BridgeError);
});

test('call: bearer header, JSON body, no redirect following', async () => {
  let seen;
  const c = createClient({ origin: 'https://b.example.com', key: 'bak_test', fetchImpl: async (url, init) => { seen = { url, init }; return okRes({ hi: 1 }); } });
  assert.deepEqual(await c.call('whoami'), { hi: 1 });
  assert.equal(seen.url, 'https://b.example.com/agent/v1/whoami');
  assert.equal(seen.init.headers.Authorization, 'Bearer bak_test');
  assert.equal(seen.init.redirect, 'error');
});

test('call: keepalive whitespace before JSON parses; 200+ok:false is an error', async () => {
  const c1 = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async () => ({ status: 200, text: async () => '   \n {"ok":true,"data":{"a":2}}' }) });
  assert.deepEqual(await c1.call('chat.wait', {}), { a: 2 });
  const c2 = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async () => errRes('unauthorized', '密钥失效') });
  await assert.rejects(c2.call('whoami'), (e) => e.code === 'unauthorized' && /密钥失效/.test(e.message));
});

test('call: non-JSON body and network failure map to BridgeError', async () => {
  const c1 = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async () => ({ status: 502, text: async () => '<html>bad gateway' }) });
  await assert.rejects(c1.call('whoami'), (e) => e.code === 'failed');
  const c2 = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(c2.call('whoami'), (e) => e.code === 'unavailable');
});

test('sendAndWait: polls partials until done; agent param omitted for claude, sent for codex', async () => {
  const calls = [];
  const replies = [
    okRes({ sessionId: 'sid-1', status: 'running' }),
    okRes({ sessionId: 'sid-1', status: 'running', partial: '想…' }),
    okRes({ sessionId: 'sid-1', status: 'done', reply: '好了' }),
  ];
  const c = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return replies.shift(); } });
  const events = [];
  const r = await c.sendAndWait({ agent: 'claude', message: 'hi', onEvent: (e) => events.push(e) });
  assert.equal(r.status, 'done'); assert.equal(r.reply, '好了'); assert.equal(r.sessionId, 'sid-1');
  assert.equal(calls[0].body.agent, undefined);
  assert.equal(events.filter((e) => e.partial).length, 1);

  const calls2 = [];
  const c2 = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async (url, init) => { calls2.push(JSON.parse(init.body)); return okRes({ sessionId: 's2', status: 'done', reply: 'ok' }); } });
  await c2.sendAndWait({ agent: 'codex', message: 'hi', sessionId: 's2' });
  assert.equal(calls2[0].agent, 'codex');
});

test('sendAndWait: needs_input and error settle without extra polls', async () => {
  const replies = [okRes({ sessionId: 's', status: 'running' }), okRes({ sessionId: 's', status: 'needs_input', pending: [{ kind: 'approval' }] })];
  const c = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async () => replies.shift() });
  const r = await c.sendAndWait({ message: 'hi' });
  assert.equal(r.status, 'needs_input'); assert.equal(replies.length, 0);
});

test('sendAndWait: failed send is not retried (not idempotent)', async () => {
  let n = 0;
  const c = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async () => { n++; throw new Error('socket reset'); } });
  await assert.rejects(c.sendAndWait({ message: 'hi' }), (e) => e.code === 'unavailable');
  assert.equal(n, 1);
});

test('abort signal cancels the wait', async () => {
  const ctl = new AbortController();
  const c = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))) });
  const p = c.call('chat.wait', {}, { signal: ctl.signal, timeoutMs: 60000 });
  ctl.abort();
  await assert.rejects(p, (e) => e.code === 'aborted');
});

test('timeout/abort cover the body-read phase (headers arrived, body stuck)', async () => {
  const stuck = (url, init) => Promise.resolve({
    status: 200,
    text: () => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))),
  });
  const c1 = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: stuck });
  await assert.rejects(c1.call('chat.wait', {}, { timeoutMs: 50 }), (e) => e.code === 'timeout');
  const ctl = new AbortController();
  const c2 = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: stuck });
  const p = c2.call('chat.wait', {}, { signal: ctl.signal, timeoutMs: 60000 });
  setTimeout(() => ctl.abort(), 20);
  await assert.rejects(p, (e) => e.code === 'aborted');
});

test('sendAndWait: chat.wait transient failure retries, then settles', async () => {
  let waits = 0;
  const c = createClient({ origin: 'https://b.example.com', key: 'k', fetchImpl: async (url) => {
    if (url.endsWith('chat.send')) return okRes({ sessionId: 's', status: 'running' });
    waits++;
    if (waits === 1) throw new Error('socket reset');
    return okRes({ sessionId: 's', status: 'done', reply: 'ok' });
  } });
  const r = await c.sendAndWait({ message: 'hi' });
  assert.equal(r.status, 'done'); assert.equal(waits, 2);
});
