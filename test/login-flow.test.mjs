import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockFreecode } from '../test-support/mock-freecode.mjs';
import { createFreecodeClient } from '../lib/freecode-client.mjs';
import { LoginManager } from '../lib/login-manager.mjs';
import { generateDpopKey, generateInstallationId } from '../lib/dpop.mjs';

function memStore() {
  let rec;
  return {
    async load() {
      return rec;
    },
    async save(p) {
      rec = structuredClone(p);
    },
    async clear() {
      rec = undefined;
    },
    peek() {
      return rec;
    },
  };
}

async function waitFor(fn, { timeout = 5000, interval = 20 } = {}) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, interval));
  }
}

test('device login -> session + models -> sync -> logout', async () => {
  const mock = await startMockFreecode({ pendingPolls: 1 });
  try {
    const client = createFreecodeClient({ authBase: mock.base, apiBase: mock.base });
    const store = memStore();
    const modelEvents = [];
    let signedOut = 0;
    const manager = new LoginManager({
      client,
      store,
      onModels: (m) => modelEvents.push(m),
      onSignedOut: () => signedOut++,
    });
    await manager.init();
    assert.equal(manager.status, 'signed_out');

    const started = await manager.startLogin();
    assert.equal(started.status, 'pending');
    assert.equal(started.pending.userCode, 'ABCD-1234');
    assert.match(started.pending.verificationUriComplete, /\/activate\?user_code=ABCD-1234$/);

    await waitFor(() => manager.status === 'signed_in' || manager.status === 'error');
    assert.equal(manager.status, 'signed_in', JSON.stringify(manager.snapshot().error));
    assert.equal(manager.user.name, 'Test User');
    assert.equal(manager.user.email, 'test@example.com');
    assert.deepEqual(manager.models.map((m) => m.id), ['free', 'muse-ember', 'gpt-astra']);
    assert.equal(modelEvents.length, 1);
    const rec = store.peek();
    assert.equal(rec.refreshToken, 'rt_1');
    assert.match(rec.installationId, /^h1_[a-f0-9]{64}$/);
    assert.equal(rec.dpopPrivateJwk.kty, 'EC');

    // token requests carried a DPoP proof and went through pending polling first
    assert.equal(mock.state.tokenRequests, 2);
    assert.equal(mock.state.boundJwk.kty, 'EC');

    // a fresh manager restores the session by refreshing the stored refresh token
    const client2 = createFreecodeClient({ authBase: mock.base, apiBase: mock.base });
    const manager2 = new LoginManager({ client: client2, store });
    await manager2.init();
    assert.equal(manager2.status, 'signed_in');
    assert.equal(manager2.user.name, 'Test User');
    assert.equal(manager2.models.length, 3);
    assert.equal(store.peek().refreshToken, 'rt_2');

    // sync picks up a model-list change
    mock.state.models.push({ id: 'ergo', label: 'Ergo' });
    await manager2.sync();
    assert.deepEqual(manager2.models.map((m) => m.id), ['free', 'muse-ember', 'gpt-astra', 'ergo']);

    // inference credentials are usable and bound to the rotated token
    const auth = await manager2.getInferenceAuth();
    assert.equal(auth.accessToken, mock.state.accessToken);
    assert.match(auth.installationId, /^h1_[a-f0-9]{64}$/);

    // logout clears state and storage
    await manager2.logout();
    assert.equal(manager2.status, 'signed_out');
    assert.equal(store.peek(), undefined);
    assert.equal(manager2.models.length, 0);
    assert.equal(manager2.user, null);
    manager.dispose();
  } finally {
    await mock.close();
  }
});

test('invalid refresh token on restore signs out and clears storage', async () => {
  const mock = await startMockFreecode();
  try {
    const client = createFreecodeClient({ authBase: mock.base, apiBase: mock.base });
    const store = memStore();
    await store.save({
      version: 1,
      refreshToken: 'rt_wrong',
      dpopPrivateJwk: generateDpopKey().privateJwk,
      installationId: generateInstallationId(),
    });
    const manager = new LoginManager({ client, store });
    await manager.init();
    assert.equal(manager.status, 'signed_out');
    assert.equal(store.peek(), undefined);
    assert.equal(manager.error.code, 'session_expired');
  } finally {
    await mock.close();
  }
});

test('cancelling a pending login leaves the manager signed out', async () => {
  const mock = await startMockFreecode({ pendingPolls: 10 });
  try {
    const client = createFreecodeClient({ authBase: mock.base, apiBase: mock.base });
    const manager = new LoginManager({ client, store: memStore() });
    const started = await manager.startLogin();
    assert.equal(started.status, 'pending');
    manager.cancelLogin();
    assert.equal(manager.status, 'signed_out');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(manager.status, 'signed_out');
    manager.dispose();
  } finally {
    await mock.close();
  }
});

test('denied device authorization reports an error', async () => {
  const mock = await startMockFreecode({ pendingPolls: 1 });
  try {
    const client = createFreecodeClient({ authBase: mock.base, apiBase: mock.base });
    // Make the polling endpoint answer access_denied by intercepting fetch once.
    const origFetch = globalThis.fetch;
    const origClient = createFreecodeClient({
      authBase: mock.base,
      apiBase: mock.base,
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/api/auth/oauth2/token')) {
          return new Response(JSON.stringify({ error: 'access_denied' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        return origFetch(url, init);
      },
    });
    void client;
    const manager = new LoginManager({ client: origClient, store: memStore() });
    await manager.startLogin();
    await waitFor(() => manager.status === 'error');
    assert.equal(manager.error.code, 'access_denied');
  } finally {
    await mock.close();
  }
});
