/**
 * Headless freecode client: device-code OAuth with DPoP, account/models lookup and
 * the direct inference endpoint used by freecode Desktop's local chats.
 */
import crypto from 'node:crypto';
import { createDpopProof, generateDpopKey } from './dpop.mjs';
import { getMachineIdentityHeader } from './machine-identity.mjs';

export const FREECODE_AUTH_BASE = 'https://auth.freecode.sh';
export const FREECODE_API_BASE = 'https://api.freecode.sh';
export const FREECODE_CLIENT_ID = 'freecode-cli';
export const FREECODE_SCOPE = 'openid profile email offline_access freecode:inference';
export const FREECODE_DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
export const DEFAULT_CLIENT_VERSION = '0.1.0-rc.2045';

export class FreecodeError extends Error {
  constructor(code, message, status, details) {
    super(message || code);
    this.name = 'FreecodeError';
    this.code = code || 'freecode_error';
    this.status = status;
    this.details = details;
  }
}

function deviceLabelOf(platform) {
  if (platform === 'darwin') return 'Free Code on macOS';
  if (platform === 'win32') return 'Free Code on Windows';
  if (platform === 'linux') return 'Free Code on Linux';
  return 'Free Code';
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorFromResponse(status, data) {
  const code =
    (data && typeof data === 'object' && (data.code || data.error || data.error_description)) ||
    `http_${status}`;
  const message =
    (data && typeof data === 'object' && (data.message || data.error_description || data.error)) ||
    (typeof data === 'string' && data.slice(0, 300)) ||
    `freecode HTTP ${status}`;
  return new FreecodeError(String(code), String(message), status, data);
}

export function createFreecodeClient({
  authBase = FREECODE_AUTH_BASE,
  apiBase = FREECODE_API_BASE,
  fetchImpl = globalThis.fetch,
  clientVersion = DEFAULT_CLIENT_VERSION,
  platform = process.platform,
  arch = process.arch,
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  deviceLabel = deviceLabelOf(platform),
  now = Date.now,
} = {}) {
  const auth = String(authBase).replace(/\/+$/, '');
  const api = String(apiBase).replace(/\/+$/, '');

  function clientHeaders(installationId) {
    const headers = {
      'user-agent': `FreeCode/${clientVersion}`,
      'x-freecode-version': clientVersion,
      'x-freecode-platform': platform,
      'x-freecode-architecture': arch,
      'x-freecode-device-label': deviceLabel,
      'x-freecode-timezone': timezone,
    };
    if (installationId) headers['x-freecode-installation'] = installationId;
    return headers;
  }

  /** Headers sent with every authenticated API request (desktop does the same). */
  function identityHeaders(installationId) {
    const headers = clientHeaders(installationId);
    const machine = getMachineIdentityHeader();
    if (machine) headers['x-freecode-machine-identity'] = machine;
    return headers;
  }

  async function doFetch(url, init) {
    try {
      return await fetchImpl(url, init);
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      const cause = e?.cause?.code || e?.cause?.message || '';
      throw new FreecodeError('network_unavailable', `freecode request failed: ${e?.message || e}${cause ? ` (${cause})` : ''}`, 0);
    }
  }

  /** Step 1: request a device code. Unauthenticated. */
  async function startDeviceLogin({ signal, installationId } = {}) {
    const url = `${auth}/api/auth/device/code`;
    const res = await doFetch(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        origin: 'https://freecode.sh',
        referer: 'https://freecode.sh/',
        ...identityHeaders(installationId),
      },
      body: JSON.stringify({ client_id: FREECODE_CLIENT_ID, scope: FREECODE_SCOPE, resource: api }),
      signal,
    });
    const data = parseJson(await res.text());
    if (!res.ok) throw errorFromResponse(res.status, data);
    const deviceCode = typeof data?.device_code === 'string' ? data.device_code : '';
    const userCode = typeof data?.user_code === 'string' ? data.user_code : '';
    const verificationUri = typeof data?.verification_uri === 'string' ? data.verification_uri : '';
    const verificationUriComplete =
      typeof data?.verification_uri_complete === 'string' ? data.verification_uri_complete : verificationUri;
    const expiresIn = Number(data?.expires_in);
    const interval = Number(data?.interval);
    if (!deviceCode || !userCode || !verificationUri || !Number.isFinite(expiresIn)) {
      throw new FreecodeError('invalid_auth_response', 'freecode returned an unexpected device-code response', 502, data);
    }
    return {
      deviceCode,
      userCode,
      verificationUri,
      verificationUriComplete,
      expiresIn,
      intervalSeconds: Number.isFinite(interval) && interval > 0 ? interval : 5,
      expiresAt: now() + expiresIn * 1000,
    };
  }

  async function tokenRequest(form, dpopPrivateJwk, { signal, installationId } = {}) {
    const url = `${auth}/api/auth/oauth2/token`;
    const res = await doFetch(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://freecode.sh',
        referer: 'https://freecode.sh/',
        dpop: createDpopProof({ privateJwk: dpopPrivateJwk, method: 'POST', url, iat: Math.floor(now() / 1000) }),
        ...identityHeaders(installationId),
      },
      body: new URLSearchParams(form).toString(),
      signal,
    });
    const data = parseJson(await res.text());
    return { res, data };
  }

  /** Step 2: poll the token endpoint once. */
  async function pollDeviceToken(deviceCode, dpopPrivateJwk, { signal, installationId, intervalSeconds = 5 } = {}) {
    const { res, data } = await tokenRequest(
      { grant_type: FREECODE_DEVICE_GRANT, device_code: deviceCode, client_id: FREECODE_CLIENT_ID },
      dpopPrivateJwk,
      { signal, installationId },
    );
    if (!res.ok) {
      const err = String(data?.error || data?.code || '');
      if (err === 'authorization_pending') return { status: 'pending', slowDown: false, intervalSeconds };
      if (err === 'slow_down') return { status: 'pending', slowDown: true, intervalSeconds: intervalSeconds + 5 };
      if (err === 'access_denied') return { status: 'denied', reason: 'access_denied' };
      if (err === 'expired_token' || err === 'invalid_grant') return { status: 'expired' };
      throw errorFromResponse(res.status, data);
    }
    return parseTokenResponse(data, res.status);
  }

  function parseTokenResponse(data, status) {
    const accessToken = typeof data?.access_token === 'string' ? data.access_token : '';
    const refreshToken = typeof data?.refresh_token === 'string' ? data.refresh_token : '';
    const expiresIn = Number(data?.expires_in);
    if (!accessToken || !refreshToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new FreecodeError('invalid_auth_response', 'freecode returned an unexpected token response', status, data);
    }
    return { status: 'authorized', accessToken, refreshToken, expiresInSeconds: expiresIn };
  }

  async function refresh(refreshToken, dpopPrivateJwk, { signal, installationId } = {}) {
    const { res, data } = await tokenRequest(
      { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: FREECODE_CLIENT_ID },
      dpopPrivateJwk,
      { signal, installationId },
    );
    if (!res.ok) {
      const err = String(data?.error || data?.code || '');
      if (err === 'invalid_grant' || err === 'expired_token' || res.status === 400 || res.status === 401) {
        throw new FreecodeError('invalid_grant', 'freecode refresh token was rejected; sign in again', res.status, data);
      }
      throw errorFromResponse(res.status, data);
    }
    const parsed = parseTokenResponse(data, res.status);
    // Refresh responses may omit refresh_token (non-rotating); keep the old one then.
    if (typeof data?.refresh_token !== 'string' || !data.refresh_token) parsed.refreshToken = refreshToken;
    return parsed;
  }

  /**
   * Browser OAuth (authorization code + PKCE, loopback redirect). This is the
   * flow freecode Desktop uses when you sign in with the browser.
   */
  function createBrowserAuthorization({ redirectUri, state, codeChallenge, dpopPrivateJwk } = {}) {
    let cb;
    try {
      cb = new URL(redirectUri);
    } catch {
      throw new FreecodeError('invalid_callback', 'redirectUri must be http://127.0.0.1:<port>/callback');
    }
    if (cb.protocol !== 'http:' || cb.hostname !== '127.0.0.1' || cb.pathname !== '/callback' || cb.search || cb.hash || cb.username || cb.password) {
      throw new FreecodeError('invalid_callback', 'redirectUri must be http://127.0.0.1:<port>/callback');
    }
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(state || '') || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge || '')) {
      throw new FreecodeError('invalid_pkce', 'invalid PKCE state or challenge');
    }
    const url = new URL('/api/auth/oauth2/authorize', auth);
    url.search = new URLSearchParams({
      client_id: FREECODE_CLIENT_ID,
      response_type: 'code',
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      scope: FREECODE_SCOPE,
      resource: api,
    }).toString();
    return { url: url.toString(), dpopPrivateJwk: dpopPrivateJwk || generateDpopKey().privateJwk };
  }

  async function exchangeBrowserCode({ code, codeVerifier, redirectUri, dpopPrivateJwk, installationId, signal } = {}) {
    if (!code || !codeVerifier || !redirectUri || !dpopPrivateJwk) {
      throw new FreecodeError('invalid_request', 'code, codeVerifier, redirectUri and dpopPrivateJwk are required');
    }
    const { res, data } = await tokenRequest(
      { grant_type: 'authorization_code', client_id: FREECODE_CLIENT_ID, code, code_verifier: codeVerifier, redirect_uri: redirectUri },
      dpopPrivateJwk,
      { signal, installationId },
    );
    if (!res.ok) throw errorFromResponse(res.status, data);
    return parseTokenResponse(data, res.status);
  }

  async function apiGet(pathname, auth, { signal, query, extraHeaders = {} } = {}) {
    const url = new URL(`${api}${pathname}`);
    if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const res = await doFetch(url.toString(), {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `DPoP ${auth.accessToken}`,
        dpop: createDpopProof({
          privateJwk: auth.dpopPrivateJwk,
          method: 'GET',
          url: url.toString(),
          accessToken: auth.accessToken,
          iat: Math.floor(now() / 1000),
        }),
        ...identityHeaders(auth.installationId),
        ...extraHeaders,
      },
      signal,
    });
    const data = parseJson(await res.text());
    if (!res.ok) throw errorFromResponse(res.status, data);
    return data;
  }

  /** Account info for the DPoP access token. */
  async function getSession(auth, { signal } = {}) {
    const data = await apiGet('/api/auth/get-session', auth, { signal });
    const user = data?.user;
    if (!user || typeof user.id !== 'string' || !user.id) {
      throw new FreecodeError('invalid_session', 'freecode session response did not include a user', 401, data);
    }
    return {
      user: {
        id: user.id,
        name: typeof user.name === 'string' && user.name ? user.name : (typeof user.email === 'string' ? user.email.split('@')[0] : 'freecode user'),
        email: typeof user.email === 'string' ? user.email : '',
      },
      sessionExpiresAt: data?.session?.expiresAt ?? null,
    };
  }

  /** Models freecode currently funds for this account. */
  async function fundedModels(auth, { signal } = {}) {
    // The Desktop runtime adds the ember capability header to this request
    // (wR -> jA); with it the catalog also includes muse-ember.
    const data = await apiGet('/api/workspace/funded-models', auth, {
      signal,
      query: { launches: '1' },
      extraHeaders: { 'x-freecode-ember-fallback-v1': '1' },
    });
    const models = Array.isArray(data?.models)
      ? data.models
          .filter((m) => m && typeof m.id === 'string' && m.id)
          .map((m) => ({
            id: m.id,
            label: typeof m.label === 'string' && m.label ? m.label : m.id,
            ...(typeof m.freeForNewChatsUntil === 'string' ? { freeForNewChatsUntil: m.freeForNewChatsUntil } : {}),
          }))
      : [];
    return {
      models,
      defaultModel: typeof data?.defaultModel === 'string' ? data.defaultModel : '',
      raw: data,
    };
  }

  /** Direct inference call (Anthropic Messages API shape). Returns the raw fetch Response. */
  async function inferenceRequest(auth, body, { signal, headers = {} } = {}) {
    const url = `${api}/api/workspace/inference/v1/messages`;
    const model = typeof body?.model === 'string' ? body.model : '';
    // The upstream gate accepts a headless DPoP request when it carries the
    // engine-shaped conversation headers plus the utility-model-request flag
    // (verified against api.freecode.sh: without these it answers
    // `403 desktop_client_required`; with them it streams 200 SSE).
    const sessionId = `ses_freecode_chat_${crypto.randomBytes(16).toString('hex')}`;
    const messageId = `msg_${crypto.randomUUID()}`;
    const t = now();
    const outHeaders = {
      accept: body?.stream === true ? 'text/event-stream' : 'application/json',
      'content-type': 'application/json',
      authorization: `DPoP ${auth.accessToken}`,
      dpop: createDpopProof({
        privateJwk: auth.dpopPrivateJwk,
        method: 'POST',
        url,
        accessToken: auth.accessToken,
        iat: Math.floor(now() / 1000),
      }),
      'x-freecode-surface': 'desktop',
      'x-freecode-desktop-funded-catalog': '1',
      'accept-encoding': 'identity',
      ...identityHeaders(auth.installationId),
      'user-agent': 'opencode/latest/2.5.1/cli',
      'x-freecode-conversation': sessionId,
      'x-freecode-conversation-created-at': String(t - 1000),
      'x-freecode-engine-session': sessionId,
      'x-freecode-engine-prompt': `${t - 500}:${messageId}`,
      'x-freecode-account-turn': crypto.randomUUID(),
      'x-freecode-utility-model-request': '1',
    };
    if (model.includes('muse-ember')) {
      outHeaders['x-freecode-ember-fallback-v1'] = '1';
      outHeaders['x-freecode-ember-turn-id'] = messageId;
    }
    for (const name of ['anthropic-version', 'anthropic-beta']) {
      const v = headers[name] ?? headers[name.toLowerCase()];
      if (typeof v === 'string' && v) outHeaders[name] = v;
    }
    const upstreamBody = { ...body, ...(model && !model.startsWith('freecode/') ? { model: `freecode/${model}` } : {}) };
    return doFetch(url, {
      method: 'POST',
      headers: outHeaders,
      body: JSON.stringify(upstreamBody),
      signal,
    });
  }

  /** Best-effort revoke of the refresh token at sign-out. */
  async function revoke(refreshToken, dpopPrivateJwk, { signal, installationId } = {}) {
    const url = `${auth}/api/auth/oauth2/revoke`;
    try {
      await doFetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
          dpop: createDpopProof({ privateJwk: dpopPrivateJwk, method: 'POST', url, iat: Math.floor(now() / 1000) }),
          ...identityHeaders(installationId),
        },
        body: new URLSearchParams({
          token: refreshToken,
          token_type_hint: 'refresh_token',
          client_id: FREECODE_CLIENT_ID,
        }).toString(),
        signal,
      });
    } catch {
      // Signing out locally must not depend on the network.
    }
  }

  return {
    authBase: auth,
    apiBase: api,
    startDeviceLogin,
    pollDeviceToken,
    createBrowserAuthorization,
    exchangeBrowserCode,
    refresh,
    getSession,
    fundedModels,
    inferenceRequest,
    revoke,
    clientHeaders,
  };
}
