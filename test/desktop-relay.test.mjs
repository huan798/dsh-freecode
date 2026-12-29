import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { parseDesktopConfig, makeEngineHeaders } from '../lib/desktop-relay.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function startFakeRelay() {
  const relayKey = 'relay-key-test';
  const captured = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/model-fallback') {
      if (req.headers.authorization !== `Bearer ${relayKey}`) {
        res.writeHead(401);
        return res.end('unauthorized');
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('null');
    }
    if (req.method === 'POST' && url.pathname === '/v1/messages') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      captured.push({ headers: req.headers, body });
      const bad = (msg) => {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: msg }));
      };
      if (req.headers['x-api-key'] !== relayKey) return bad('bad relay key');
      if (!/^ses_freecode_chat_[a-f0-9]{32}$/.test(req.headers['x-freecode-conversation'] || '')) return bad('bad conversation');
      if (req.headers['x-freecode-engine-session'] !== req.headers['x-freecode-conversation']) return bad('session mismatch');
      if (!/^\d{13}:msg_[0-9a-f-]+$/.test(req.headers['x-freecode-engine-prompt'] || '')) return bad('bad engine prompt');
      if (!UUID_RE.test(req.headers['x-freecode-account-turn'] || '')) return bad('bad account turn');
      if (!String(req.headers['user-agent'] || '').startsWith('opencode/')) return bad('bad user agent');
      if (String(body.model).includes('muse-ember') && !/^msg_[0-9a-f-]+$/.test(req.headers['x-freecode-ember-turn-id'] || '')) return bad('missing ember turn id');
      const text = 'desktop relay ok';
      if (body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        const send = (event, payload) => res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
        send('message_start', { type: 'message_start', message: { id: 'msg_relay_1', type: 'message', role: 'assistant', model: 'free', content: [], usage: { input_tokens: 5, output_tokens: 0 } } });
        send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        for (const piece of ['desktop ', 'relay ', 'ok']) {
          await sleep(3);
          send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
        }
        send('content_block_stop', { type: 'content_block_stop', index: 0 });
        send('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } });
        send('message_stop', { type: 'message_stop' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id: 'msg_relay_1', type: 'message', role: 'assistant', model: 'free', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 3 } }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    relayKey,
    relayOrigin: `http://127.0.0.1:${server.address().port}`,
    captured,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}

function makeCtx() {
  const creds = new Map();
  const records = new Map();
  const routes = new Map();
  const effects = [];
  const providerEvents = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    credentials: {
      async set(ref, value) {
        creds.set(ref, value);
      },
      async readRecord(key) {
        return records.get(key);
      },
      async modifyRecord(key, fn) {
        const next = await fn(records.get(key));
        if (next !== undefined) records.set(key, next);
        return records.get(key);
      },
      async deleteRecord(key) {
        records.delete(key);
      },
    },
    webServer: {
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    piAiProviders: {
      register(provider, profile) {
        const handle = () => {
          handle.disposed = true;
          providerEvents.push({ type: 'dispose', provider });
        };
        handle.provider = provider;
        handle.profile = profile;
        handle.disposed = false;
        handle.replace = (next) => {
          handle.profile = next;
          providerEvents.push({ type: 'replace', provider, profile: next });
        };
        providerEvents.push({ type: 'register', provider, profile });
        return handle;
      },
    },
    effect(fn) {
      const d = fn();
      if (typeof d === 'function') effects.push(d);
      return d;
    },
  };
  return { ctx, creds, records, routes, effects, providerEvents };
}

function callRoute(routes, path, method = 'GET') {
  const route = routes.get(path);
  if (!route) return Promise.resolve({ status: 404, body: null });
  return new Promise((resolve) => {
    const headers = {};
    let status = 200;
    const res = {
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      writeHead(s, h) {
        status = s;
        if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
      },
      end(body) {
        let parsed = null;
        try {
          parsed = body ? JSON.parse(body) : null;
        } catch {
          parsed = body;
        }
        resolve({ status, headers, body: parsed });
      },
    };
    Promise.resolve(route.handler({ method, headers: {}, url: path }, res, { principal: { kind: 'owner' } })).catch((e) => {
      resolve({ status: 500, body: { thrown: String(e?.stack || e) } });
    });
  });
}

test('makeEngineHeaders produces engine-shaped conversation/session/prompt/account-turn headers', () => {
  const now = 1798533044505;
  const free = makeEngineHeaders('free', { now: () => now });
  assert.match(free['x-freecode-conversation'], /^ses_freecode_chat_[a-f0-9]{32}$/);
  assert.equal(free['x-freecode-engine-session'], free['x-freecode-conversation']);
  assert.match(free['x-freecode-engine-prompt'], /^\d{13}:msg_[0-9a-f-]+$/);
  assert.match(free['x-freecode-account-turn'], UUID_RE);
  assert.equal(free['x-freecode-ember-turn-id'], undefined);
  assert.equal(free['x-freecode-conversation-created-at'], String(now - 1000));
  assert.match(free['user-agent'], /^opencode\//);
  const muse = makeEngineHeaders('muse-ember', { now: () => now });
  assert.match(muse['x-freecode-ember-turn-id'], /^msg_[0-9a-f-]+$/);
  assert.equal(muse['x-freecode-engine-prompt'].split(':')[1], muse['x-freecode-ember-turn-id']);
});

test('parseDesktopConfig rejects non-loopback relays', () => {
  const cfg = {
    plugins: [{ options: { relayOrigin: 'https://evil.example', relayKey: 'k', fundedSubagentModels: [{ id: 'free', label: 'Free' }] } }],
  };
  assert.equal(parseDesktopConfig(cfg), null);
});

test('Host plugin uses the Desktop relay: discovers account/models, registers provider, forwards with engine headers', async () => {
  const relay = await startFakeRelay();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-freecode-relay-'));
  const cfgPath = path.join(tmp, 'opencode.json');
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      plugins: [
        {
          package: '@freecode/tui-v2',
          options: {
            relayOrigin: relay.relayOrigin,
            relayKey: relay.relayKey,
            account: { name: 'Relay User', email: 'relay@example.com' },
            fundedSubagentModels: [
              { id: 'free', label: 'DeepSeek 4.1 Flash 12-14' },
              { id: 'muse-ember', label: 'Muse Ember 1.1' },
            ],
          },
        },
      ],
      providers: {
        freecode: {
          settings: { baseURL: `${relay.relayOrigin}/v1`, apiKey: relay.relayKey },
          models: {
            free: { name: 'DeepSeek 4.1 Flash 12-14', capabilities: { tools: true, input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 32768 } },
            'muse-ember': { name: 'Muse Ember 1.1', capabilities: { tools: true, input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 32768 } },
          },
        },
      },
    }),
  );
  const t = makeCtx();
  apply(t.ctx, { gatewayPort: 0, desktopConfigPath: cfgPath, desktopProbeMs: 500, desktopPollMs: 2000, authBase: 'http://127.0.0.1:1', apiBase: 'http://127.0.0.1:1' });
  try {
    let status = null;
    for (let i = 0; i < 100; i++) {
      if (t.routes.size === 6) {
        status = await callRoute(t.routes, '/freecode/ui/status', 'GET');
        if (status.body?.desktop?.connected && status.body.gatewayUrl && !status.body.gatewayUrl.includes(':0/')) break;
      }
      await sleep(25);
    }
    assert.ok(status?.body?.desktop?.connected, `desktop relay not detected: ${JSON.stringify(status)}`);
    assert.equal(status.body.modelsSource, 'desktop');
    assert.equal(status.body.desktop.account.email, 'relay@example.com');
    assert.deepEqual(status.body.models.map((m) => m.id), ['free', 'muse-ember']);

    let reg = null;
    for (let i = 0; i < 100; i++) {
      reg = t.providerEvents.find((e) => e.type === 'register');
      if (reg) break;
      await sleep(20);
    }
    assert.ok(reg, 'provider not registered');
    assert.equal(reg.provider, 'freecode');
    assert.equal(reg.profile.api, 'anthropic-messages');
    assert.match(reg.profile.baseURL, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(reg.profile.apiKeyEnv, 'FREECODE_LOCAL_KEY');
    assert.deepEqual(reg.profile.models.map((m) => m.id), ['free', 'muse-ember']);
    assert.equal(reg.profile.models[0].name, 'DeepSeek 4.1 Flash 12-14');
    assert.equal(reg.profile.models[0].contextWindow, 200000);
    assert.equal(reg.profile.models[0].maxTokens, 32768);
    assert.deepEqual(reg.profile.models[0].input, ['text', 'image']);

    const localKey = t.creds.get('FREECODE_LOCAL_KEY');
    // Streamed request for muse-ember: relay must receive engine-style headers.
    const streamRes = await fetch(`${reg.profile.baseURL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': localKey, accept: 'text/event-stream' },
      body: JSON.stringify({ model: 'muse-ember', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(streamRes.status, 200);
    const sse = await streamRes.text();
    assert.match(sse, /event: message_start/);
    assert.match(sse, /desktop /);
    assert.match(sse, /event: message_stop/);
    assert.equal(relay.captured.length, 1);
    const sent = relay.captured[0];
    assert.equal(sent.body.model, 'muse-ember');
    assert.equal(sent.headers['x-api-key'], relay.relayKey);
    assert.match(sent.headers['x-freecode-conversation'], /^ses_freecode_chat_[a-f0-9]{32}$/);
    assert.equal(sent.headers['x-freecode-engine-session'], sent.headers['x-freecode-conversation']);
    assert.match(sent.headers['x-freecode-engine-prompt'], /^\d{13}:msg_/);
    assert.match(sent.headers['x-freecode-account-turn'], UUID_RE);
    assert.match(sent.headers['x-freecode-ember-turn-id'], /^msg_/);
    assert.match(String(sent.headers['user-agent']), /^opencode\//);

    // Non-stream request for free: no ember header.
    const plain = await fetch(`${reg.profile.baseURL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': localKey },
      body: JSON.stringify({ model: 'free', max_tokens: 32, stream: false, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(plain.status, 200);
    const json = await plain.json();
    assert.equal(json.content[0].text, 'desktop relay ok');
    assert.equal(relay.captured[1].body.model, 'free');
    assert.equal(relay.captured[1].headers['x-freecode-ember-turn-id'], undefined);

    // Relay goes away: next forced check drops the provider.
    await relay.close();
    await sleep(600);
    const after = await callRoute(t.routes, '/freecode/ui/sync', 'POST');
    assert.equal(after.body.desktop.connected, false);
    assert.equal(after.body.modelsSource, 'none');
    let disposed = false;
    for (let i = 0; i < 100; i++) {
      disposed = t.providerEvents.some((e) => e.type === 'dispose');
      if (disposed) break;
      await sleep(20);
    }
    assert.equal(disposed, true, 'provider should be disposed after relay loss');
  } finally {
    for (const d of t.effects) {
      try {
        d();
      } catch {}
    }
    await sleep(50);
    await relay.close().catch(() => {});
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }
});
