/**
 * Local mock of freecode's auth + workspace API used by the test suite.
 * It verifies the DPoP proofs our client signs (signature, htm/htu, ath, key binding)
 * and streams Anthropic-shaped SSE for inference.
 */
import http from 'node:http';
import { verifyDpopProof, dpopAth } from '../lib/dpop.mjs';
import { FREECODE_CLIENT_ID, FREECODE_DEVICE_GRANT, FREECODE_SCOPE } from '../lib/freecode-client.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res, status, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(b) });
  res.end(b);
}

export async function startMockFreecode({ pendingPolls = 1, slowDownOn = -1 } = {}) {
  const state = {
    pendingPolls,
    slowDownOn,
    tokenPolls: 0,
    tokenRequests: 0,
    inferenceRequests: [],
    requests: [],
    models: [
      { id: 'free', label: 'DeepSeek 4.1 Flash 12-14' },
      { id: 'muse-ember', label: 'Muse Ember 1.1' },
      { id: 'gpt-astra', label: 'GPT-6.3 Astra' },
    ],
    defaultModel: 'free',
    accessToken: 'at_1',
    refreshToken: 'rt_1',
    tokenSeq: 1,
    boundJwk: null,
    deviceCode: null,
    user: { id: 'usr_test', name: 'Test User', email: 'test@example.com' },
    eventStreamMode: 'text',
    failure: null,
  };
  let origin = '';

  function proofCheck(req, pathname, { requireAth = false } = {}) {
    const header = req.headers.dpop;
    if (typeof header !== 'string' || !header) return { error: 'missing dpop header' };
    try {
      const { payload } = verifyDpopProof(header);
      if (payload.htm !== req.method) return { error: 'dpop htm mismatch' };
      if (payload.htu !== `${origin}${pathname}`) return { error: `dpop htu mismatch: ${payload.htu}` };
      const accessToken = String(req.headers.authorization || '').replace(/^DPoP /, '');
      if (requireAth) {
        if (!payload.ath) return { error: 'missing ath' };
        if (payload.ath !== dpopAth(accessToken)) return { error: 'ath mismatch' };
      }
      if (state.boundJwk && (payload.ath || requireAth)) {
        const pub = verifyDpopProof(header).header.jwk;
        if (pub.x !== state.boundJwk.x || pub.y !== state.boundJwk.y) return { error: 'dpop key does not match token binding' };
      }
      return { ok: true, payload };
    } catch (e) {
      return { error: e.message };
    }
  }

  function requireApiAuth(req, res, pathname) {
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('DPoP ')) {
      json(res, 401, { error: 'authentication_required', message: 'Sign in to continue.' });
      return false;
    }
    const token = auth.slice(5);
    if (token !== state.accessToken) {
      json(res, 401, { error: 'invalid_session', message: 'invalid token' });
      return false;
    }
    const check = proofCheck(req, pathname, { requireAth: true });
    if (check.error) {
      json(res, 401, { error: 'invalid_dpop_proof', message: check.error });
      return false;
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, origin || 'http://127.0.0.1');
    const path = url.pathname;
    const raw = await readBody(req);
    state.requests.push({ method: req.method, path, headers: req.headers, body: raw });

    if (state.failure) {
      return json(res, state.failure.status || 500, state.failure.body || { error: 'mock_failure' });
    }

    if (path === '/__state') return json(res, 200, state);

    if (req.method === 'POST' && path === '/api/auth/device/code') {
      const body = raw ? JSON.parse(raw) : {};
      if (body.client_id !== FREECODE_CLIENT_ID || body.scope !== FREECODE_SCOPE) {
        return json(res, 400, { error: 'invalid_request', error_description: 'bad client or scope' });
      }
      state.deviceCode = 'dc_test_123';
      state.tokenPolls = 0;
      state.tokenRequests = 0;
      return json(res, 200, {
        device_code: state.deviceCode,
        user_code: 'ABCD-1234',
        verification_uri: `${origin}/activate`,
        verification_uri_complete: `${origin}/activate?user_code=ABCD-1234`,
        expires_in: 900,
        interval: 0.02,
      });
    }

    if (req.method === 'POST' && path === '/api/auth/oauth2/token') {
      const check = proofCheck(req, path, { requireAth: false });
      if (check.error) return json(res, 400, { error: 'invalid_dpop_proof', error_description: check.error });
      const form = new URLSearchParams(raw);
      if (form.get('client_id') !== FREECODE_CLIENT_ID) return json(res, 401, { error: 'invalid_client' });
      const grant = form.get('grant_type');
      if (grant === FREECODE_DEVICE_GRANT) {
        if (form.get('device_code') !== state.deviceCode) return json(res, 400, { error: 'invalid_grant' });
        state.tokenRequests += 1;
        const poll = state.tokenPolls++;
        if (state.slowDownOn === poll) return json(res, 400, { error: 'slow_down' });
        if (poll < state.pendingPolls) return json(res, 400, { error: 'authorization_pending' });
        state.deviceCode = null;
        // Bind the token to the proof key recorded from the header.
        state.boundJwk = verifyDpopProof(req.headers.dpop).header.jwk;
        return json(res, 200, {
          access_token: state.accessToken,
          refresh_token: state.refreshToken,
          token_type: 'DPoP',
          expires_in: 3600,
        });
      }
      if (grant === 'refresh_token') {
        if (form.get('refresh_token') !== state.refreshToken) return json(res, 400, { error: 'invalid_grant' });
        state.tokenSeq += 1;
        state.accessToken = `at_${state.tokenSeq}`;
        state.refreshToken = `rt_${state.tokenSeq}`;
        state.boundJwk = verifyDpopProof(req.headers.dpop).header.jwk;
        return json(res, 200, {
          access_token: state.accessToken,
          refresh_token: state.refreshToken,
          token_type: 'DPoP',
          expires_in: 3600,
        });
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }

    if (req.method === 'POST' && path === '/api/auth/oauth2/revoke') {
      const check = proofCheck(req, path, { requireAth: false });
      if (check.error) return json(res, 400, { error: 'invalid_dpop_proof' });
      state.revoked = true;
      return json(res, 200, { ok: true });
    }

    if (req.method === 'GET' && path === '/api/auth/get-session') {
      if (!requireApiAuth(req, res, path)) return;
      return json(res, 200, { user: state.user, session: { expiresAt: new Date(Date.now() + 3600_000).toISOString() } });
    }

    if (req.method === 'GET' && path === '/api/workspace/funded-models') {
      if (!requireApiAuth(req, res, path)) return;
      // Live upstream only lists muse-ember when the ember capability header
      // is present; mirror that gate so the client is exercised.
      const models = state.models.filter((m) => m.id !== 'muse-ember' || req.headers['x-freecode-ember-fallback-v1'] === '1');
      return json(res, 200, { models, defaultModel: state.defaultModel });
    }

    if (req.method === 'POST' && path === '/api/workspace/inference/v1/messages') {
      if (!requireApiAuth(req, res, path)) return;
      if (req.headers['x-freecode-surface'] !== 'desktop') {
        return json(res, 403, { error: 'device_verification_required', message: 'desktop surface required' });
      }
      if (!/^h1_[a-f0-9]{64}$/.test(String(req.headers['x-freecode-installation'] || ''))) {
        return json(res, 403, { error: 'device_verification_required', message: 'installation required' });
      }
      // Mirror the live upstream gate: headless DPoP inference is refused
      // unless the engine-shaped conversation headers and the
      // utility-model-request flag are present.
      if (
        req.headers['x-freecode-utility-model-request'] !== '1' ||
        !/^ses_freecode_chat_[a-f0-9]{32}$/.test(String(req.headers['x-freecode-conversation'] || '')) ||
        req.headers['x-freecode-engine-session'] !== req.headers['x-freecode-conversation'] ||
        !/^\d{13}:msg_[0-9a-f-]+$/.test(String(req.headers['x-freecode-engine-prompt'] || '')) ||
        !UUID_RE.test(String(req.headers['x-freecode-account-turn'] || '')) ||
        !String(req.headers['user-agent'] || '').startsWith('opencode/')
      ) {
        return json(res, 403, {
          type: 'error',
          error: { type: 'api_error', message: 'Open the latest Freecode Desktop app and sign in to continue.' },
          code: 'desktop_client_required',
        });
      }
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return json(res, 400, { error: 'invalid_request', message: 'invalid json' });
      }
      if (String(body.model || '').includes('muse-ember') && req.headers['x-freecode-ember-fallback-v1'] !== '1') {
        return json(res, 403, {
          type: 'error',
          error: { type: 'api_error', message: 'This model is not available on your account. Choose another model.' },
          code: 'unsupported_model_route',
        });
      }
      state.inferenceRequests.push({ headers: req.headers, body });

      const text = `Hello from mock freecode (${body.model}).`;
      if (body.stream !== true) {
        return json(res, 200, {
          id: 'msg_mock_1',
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [{ type: 'text', text }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 11, output_tokens: 7 },
        });
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'request-id': 'req_mock_1',
        'x-freecode-funded-model': String(body.model).replace(/^freecode\//, ''),
      });
      let closed = false;
      res.on('close', () => {
        closed = true;
      });
      const send = (event, payload) => {
        if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      };
      send('message_start', {
        type: 'message_start',
        message: { id: 'msg_mock_1', type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 11, output_tokens: 0 } },
      });
      send('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      const pieces = ['Hello ', 'from ', 'mock ', 'freecode.'];
      for (const piece of pieces) {
        await new Promise((r) => setTimeout(r, 5));
        send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: piece } });
      }
      send('content_block_stop', { type: 'content_block_stop', index: 0 });
      send('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } });
      send('message_stop', { type: 'message_stop' });
      res.end();
      return;
    }

    json(res, 404, { error: 'not_found', message: `${req.method} ${path}` });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      origin = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  return {
    base: origin,
    port: server.address().port,
    state,
    async close() {
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
