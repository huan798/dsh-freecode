import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { startMockFreecode } from '../test-support/mock-freecode.mjs';
import { apply } from '../index.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NO_DESKTOP_CONFIG = path.join(os.tmpdir(), 'dsh-freecode-no-desktop-config.json');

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
      async resolve(ref) {
        return creds.has(ref) ? { value: creds.get(ref), source: 'store' } : undefined;
      },
      async unset(ref) {
        creds.delete(ref);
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
        return () => {
          routes.delete(route.path);
        };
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

function callRoute(routes, path, method = 'GET', peer = { principal: { kind: 'owner' } }) {
  const route = routes.get(path);
  if (!route) return Promise.resolve({ status: 404, headers: {}, body: null });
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
    Promise.resolve(route.handler({ method, headers: {}, url: path }, res, peer)).catch((e) => {
      resolve({ status: 500, headers, body: { thrown: String(e?.stack || e) } });
    });
  });
}

test('Host plugin: UI routes -> login -> provider registration -> gateway inference -> sync -> logout', async () => {
  const mock = await startMockFreecode({ pendingPolls: 1 });
  const t = makeCtx();
  apply(t.ctx, { gatewayPort: 0, authBase: mock.base, apiBase: mock.base, desktopConfigPath: NO_DESKTOP_CONFIG });
  try {
    // Wait for routes + gateway.
    let status = null;
    for (let i = 0; i < 100; i++) {
      if (t.routes.size === 6) {
        status = await callRoute(t.routes, '/freecode/ui/status', 'GET');
        if (status.body?.gatewayUrl && !status.body.gatewayUrl.includes(':0/')) break;
      }
      await sleep(25);
    }
    assert.ok(status?.body?.gatewayUrl, `gateway did not start: ${JSON.stringify(status)}`);
    assert.equal(status.status, 200);
    assert.equal(status.body.status, 'signed_out');
    assert.equal(status.body.providerId, 'freecode');
    assert.match(status.body.gatewayUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);

    // Owner-only + method checks.
    const forbidden = await callRoute(t.routes, '/freecode/ui/status', 'GET', { principal: { kind: 'user' } });
    assert.equal(forbidden.status, 403);
    const wrongMethod = await callRoute(t.routes, '/freecode/ui/status', 'POST');
    assert.equal(wrongMethod.status, 405);

    // Start device login through the UI route.
    const login = await callRoute(t.routes, '/freecode/ui/login/start', 'POST');
    assert.equal(login.status, 200);
    assert.equal(login.body.status, 'pending');
    assert.equal(login.body.pending.userCode, 'ABCD-1234');
    assert.match(login.body.pending.verificationUriComplete, /\/activate\?user_code=ABCD-1234$/);

    // Wait for the background polling to complete and the provider to register.
    let signed = null;
    for (let i = 0; i < 200; i++) {
      const s = await callRoute(t.routes, '/freecode/ui/status', 'GET');
      if (s.body.status === 'signed_in') {
        signed = s;
        break;
      }
      await sleep(25);
    }
    assert.ok(signed, `did not become signed_in: ${JSON.stringify(await callRoute(t.routes, '/freecode/ui/status', 'GET'))}`);
    assert.equal(signed.body.user.email, 'test@example.com');
    assert.deepEqual(signed.body.models.map((m) => m.id), ['free', 'muse-ember', 'gpt-astra']);

    let reg = null;
    for (let i = 0; i < 100; i++) {
      reg = t.providerEvents.find((e) => e.type === 'register');
      if (reg) break;
      await sleep(20);
    }
    assert.ok(reg, 'provider was not registered');
    assert.equal(reg.provider, 'freecode');
    assert.equal(reg.profile.api, 'anthropic-messages');
    assert.equal(reg.profile.apiKeyEnv, 'FREECODE_LOCAL_KEY');
    assert.match(reg.profile.baseURL, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(reg.profile.displayName, 'Freecode');
    assert.deepEqual(reg.profile.models.map((m) => m.id), ['free', 'muse-ember', 'gpt-astra']);
    assert.equal(reg.profile.models[0].name, 'DeepSeek 4.1 Flash 12-14');
    assert.equal(reg.profile.models[0].contextWindow, 200000);
    assert.equal(reg.profile.models[0].maxTokens, 32768);
    assert.deepEqual(reg.profile.models[0].input, ['text']);

    const localKey = t.creds.get('FREECODE_LOCAL_KEY');
    assert.match(localKey, /^[a-f0-9]{64}$/);
    const rec = t.records.get('dsh-freecode/account');
    assert.equal(rec.kind, 'grant');
    assert.equal(rec.payload.refreshToken, 'rt_1');
    assert.match(rec.payload.installationId, /^h1_[a-f0-9]{64}$/);

    // Call the gateway the way DSH's pi-ai adapter will: baseURL + /v1/messages + x-api-key.
    const gw = await fetch(`${reg.profile.baseURL}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': localKey, accept: 'text/event-stream' },
      body: JSON.stringify({ model: 'gpt-astra', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(gw.status, 200);
    const sse = await gw.text();
    assert.match(sse, /event: message_start/);
    assert.match(sse, /Hello /);
    assert.match(sse, /event: message_stop/);
    const sent = mock.state.inferenceRequests.at(-1);
    assert.equal(sent.body.model, 'freecode/gpt-astra');
    assert.equal(sent.body.messages[0].content, 'hi');
    assert.equal(sent.headers['x-freecode-surface'], 'desktop');
    assert.equal(sent.headers['x-freecode-installation'], rec.payload.installationId);
    assert.match(String(sent.headers.authorization), /^DPoP at_/);
    assert.equal(typeof sent.headers.dpop, 'string');

    // Sync picks up a new model and calls replace() with the full updated profile.
    mock.state.models.push({ id: 'ergo', label: 'Ergo' });
    const sync = await callRoute(t.routes, '/freecode/ui/sync', 'POST');
    assert.equal(sync.status, 200);
    let replaced = null;
    for (let i = 0; i < 100; i++) {
      replaced = t.providerEvents.find((e) => e.type === 'replace');
      if (replaced) break;
      await sleep(20);
    }
    assert.ok(replaced, 'replace() was not called');
    assert.deepEqual(replaced.profile.models.map((m) => m.id), ['free', 'muse-ember', 'gpt-astra', 'ergo']);

    // Logout disposes the provider and removes the credential record.
    const out = await callRoute(t.routes, '/freecode/ui/logout', 'POST');
    assert.equal(out.status, 200);
    assert.equal(out.body.status, 'signed_out');
    let disposed = false;
    for (let i = 0; i < 100; i++) {
      disposed = t.providerEvents.some((e) => e.type === 'dispose');
      if (disposed) break;
      await sleep(20);
    }
    assert.equal(disposed, true, 'provider was not disposed');
    assert.equal(t.records.has('dsh-freecode/account'), false);
    assert.equal(t.creds.get('FREECODE_LOCAL_KEY'), localKey);
  } finally {
    for (const d of t.effects) {
      try {
        d();
      } catch {}
    }
    await sleep(50);
    await mock.close();
  }
});

test('Host plugin restores a saved session on startup without the UI', async () => {
  const mock = await startMockFreecode();
  // Pre-seed credentials via a first fake ctx, then reuse the fake credential maps.
  const t = makeCtx();
  apply(t.ctx, { gatewayPort: 0, authBase: mock.base, apiBase: mock.base, desktopConfigPath: NO_DESKTOP_CONFIG });
  try {
    for (let i = 0; i < 100; i++) {
      const s = t.routes.size === 6 ? await callRoute(t.routes, '/freecode/ui/status', 'GET') : null;
      if (s?.body?.gatewayUrl && !s.body.gatewayUrl.includes(':0/')) break;
      await sleep(25);
    }
    // Perform a full login first, then simulate a restart with the same credential maps.
    await callRoute(t.routes, '/freecode/ui/login/start', 'POST');
    for (let i = 0; i < 200; i++) {
      const s = await callRoute(t.routes, '/freecode/ui/status', 'GET');
      if (s.body.status === 'signed_in') break;
      await sleep(25);
    }
    assert.equal(t.records.has('dsh-freecode/account'), true);

    // Restart: fresh ctx sharing the same credential records, but no UI actions.
    const t2 = makeCtx();
    for (const [k, v] of t.records) t2.records.set(k, v);
    apply(t2.ctx, { gatewayPort: 0, authBase: mock.base, apiBase: mock.base, desktopConfigPath: NO_DESKTOP_CONFIG });
    let restored = null;
    for (let i = 0; i < 200; i++) {
      restored = t2.providerEvents.find((e) => e.type === 'register');
      if (restored) break;
      await sleep(25);
    }
    assert.ok(restored, 'saved session did not register the provider after restart');
    assert.deepEqual(restored.profile.models.map((m) => m.id), ['free', 'muse-ember', 'gpt-astra']);
    const st = await callRoute(t2.routes, '/freecode/ui/status', 'GET');
    assert.equal(st.body.status, 'signed_in');
    for (const d of t2.effects) {
      try {
        d();
      } catch {}
    }
    await sleep(50);
  } finally {
    for (const d of t.effects) {
      try {
        d();
      } catch {}
    }
    await sleep(50);
    await mock.close();
  }
});
