import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockFreecode } from '../test-support/mock-freecode.mjs';
import { createFreecodeClient } from '../lib/freecode-client.mjs';
import { LoginManager } from '../lib/login-manager.mjs';
import { createGateway } from '../lib/gateway.mjs';
import { generateDpopKey, generateInstallationId } from '../lib/dpop.mjs';

async function setup() {
  const mock = await startMockFreecode();
  const client = createFreecodeClient({ authBase: mock.base, apiBase: mock.base });
  const dpop = generateDpopKey();
  const installationId = generateInstallationId();
  let record = { version: 1, refreshToken: 'rt_1', dpopPrivateJwk: dpop.privateJwk, installationId };
  const store = {
    async load() {
      return record;
    },
    async save(p) {
      record = p;
    },
    async clear() {
      record = undefined;
    },
  };
  const manager = new LoginManager({ client, store });
  await manager.init();
  assert.equal(manager.status, 'signed_in');
  const localKey = 'local-test-key';
  const gateway = createGateway({
    port: 0,
    localKey,
    forward: async (body, { signal, headers }) => {
      const auth = await manager.getInferenceAuth();
      return client.inferenceRequest(auth, body, { signal, headers });
    },
    listModels: () => manager.models,
  });
  await gateway.start();
  return { mock, client, manager, gateway, localKey, installationId };
}

test('gateway enforces the local key and lists models in Anthropic shape', async () => {
  const { mock, manager, gateway, localKey } = await setup();
  try {
    const unauth = await fetch(`${gateway.url}/v1/models`);
    assert.equal(unauth.status, 401);
    const body = await unauth.json();
    assert.equal(body.type, 'error');
    assert.equal(body.error.type, 'authentication_error');

    const models = await fetch(`${gateway.url}/v1/models`, { headers: { 'x-api-key': localKey } });
    assert.equal(models.status, 200);
    const list = await models.json();
    assert.equal(list.has_more, false);
    assert.deepEqual(list.data.map((m) => m.id), ['free', 'muse-ember', 'gpt-astra']);
    assert.equal(list.data[0].type, 'model');
    assert.equal(list.data[0].display_name, 'DeepSeek 4.1 Flash 12-14');
    assert.equal(list.first_id, 'free');
    assert.equal(list.last_id, 'gpt-astra');

    const bearer = await fetch(`${gateway.url}/v1/models`, { headers: { authorization: `Bearer ${localKey}` } });
    assert.equal(bearer.status, 200);
  } finally {
    await gateway.close();
    manager.dispose();
    await mock.close();
  }
});

test('POST /v1/messages streams SSE through to freecode inference with DPoP + desktop headers', async () => {
  const { mock, manager, gateway, localKey, installationId } = await setup();
  try {
    const res = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': localKey, accept: 'text/event-stream' },
      body: JSON.stringify({
        model: 'muse-ember',
        max_tokens: 256,
        stream: true,
        system: 'You are a test.',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ name: 'get_weather', description: 'weather', input_schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }],
      }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const text = await res.text();
    assert.match(text, /event: message_start/);
    assert.match(text, /Hello /);
    assert.match(text, /event: message_stop/);

    assert.equal(mock.state.inferenceRequests.length, 1);
    const sent = mock.state.inferenceRequests[0];
    assert.equal(sent.body.model, 'freecode/muse-ember');
    assert.equal(sent.body.stream, true);
    assert.equal(sent.body.system, 'You are a test.');
    assert.equal(sent.body.messages[0].content, 'hi');
    assert.equal(sent.body.tools[0].name, 'get_weather');
    assert.equal(sent.headers['x-freecode-surface'], 'desktop');
    assert.equal(sent.headers['x-freecode-installation'], installationId);
    assert.equal(sent.headers['accept-encoding'], 'identity');
    assert.equal(sent.headers['x-freecode-ember-fallback-v1'], '1');
    // Headless direct inference requires the engine-shaped conversation
    // headers plus the utility-model-request flag (live upstream gate).
    assert.equal(sent.headers['x-freecode-utility-model-request'], '1');
    assert.match(sent.headers['x-freecode-conversation'], /^ses_freecode_chat_[0-9a-f]{32}$/);
    assert.equal(sent.headers['x-freecode-engine-session'], sent.headers['x-freecode-conversation']);
    assert.match(sent.headers['x-freecode-engine-prompt'], /^\d{13}:msg_[0-9a-f-]+$/);
    assert.match(sent.headers['x-freecode-account-turn'], /^[0-9a-f-]{36}$/);
    assert.match(sent.headers['x-freecode-ember-turn-id'], /^msg_/);
    assert.match(sent.headers['user-agent'], /^opencode\//);
    assert.match(String(sent.headers.authorization), /^DPoP at_\d+$/);
    assert.equal(typeof sent.headers.dpop, 'string');
  } finally {
    await gateway.close();
    manager.dispose();
    await mock.close();
  }
});

test('non-stream response is passed through unchanged; already-prefixed models are not doubled', async () => {
  const { mock, manager, gateway, localKey } = await setup();
  try {
    const res = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': localKey },
      body: JSON.stringify({ model: 'freecode/free', max_tokens: 64, stream: false, messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/json/);
    const json = await res.json();
    assert.equal(json.type, 'message');
    assert.match(json.content[0].text, /Hello from mock freecode/);
    assert.equal(mock.state.inferenceRequests[0].body.model, 'freecode/free');
    assert.equal(mock.state.inferenceRequests[0].headers['x-freecode-ember-fallback-v1'], undefined);
  } finally {
    await gateway.close();
    manager.dispose();
    await mock.close();
  }
});

test('gateway rejects malformed requests', async () => {
  const { mock, manager, gateway, localKey } = await setup();
  try {
    const badJson = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': localKey },
      body: '{not json',
    });
    assert.equal(badJson.status, 400);
    const noModel = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': localKey },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(noModel.status, 400);
    const noMessages = await fetch(`${gateway.url}/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': localKey },
      body: JSON.stringify({ model: 'free', messages: [] }),
    });
    assert.equal(noMessages.status, 400);
  } finally {
    await gateway.close();
    manager.dispose();
    await mock.close();
  }
});
