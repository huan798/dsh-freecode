/**
 * dsh-freecode — Host plugin.
 *
 * Headless-first: the user signs in to a freecode account inside the plugin
 * (device-code OAuth + DPoP) and no freecode Desktop client is needed. The
 * direct inference endpoint refuses plain headless requests with
 * `403 desktop_client_required`, but accepts them when they carry the
 * engine-shaped conversation headers plus the utility-model-request flag
 * (verified against api.freecode.sh). This plugin:
 *
 * 1. Signs the account in (device code), reads the account and its funded
 *    models, and registers them with DSH's pi-ai provider registry under a
 *    custom provider ("freecode").
 * 2. Runs a loopback Anthropic-Messages gateway that forwards to freecode's
 *    direct inference endpoint with DPoP + engine-shaped headers.
 * 3. Keeps an optional fallback to a running freecode Desktop relay
 *    (discovered from its opencode.json) for accounts/models that only the
 *    Desktop app exposes (e.g. muse-ember).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createFreecodeClient, DEFAULT_CLIENT_VERSION, FreecodeError } from './lib/freecode-client.mjs';
import { LoginManager } from './lib/login-manager.mjs';
import { createGateway } from './lib/gateway.mjs';
import {
  desktopConfigCandidates,
  findDesktopExecutable,
  makeEngineHeaders,
  probeDesktopRelay,
  readDesktopRelay,
} from './lib/desktop-relay.mjs';

export const name = 'freecode';
export const inject = ['piAiProviders', 'webServer', 'credentials'];

const ACCOUNT_KEY = 'dsh-freecode/account';
const LOCAL_KEY_REF = 'FREECODE_LOCAL_KEY';

const FALLBACK_MODELS = [
  { id: 'free', label: 'DeepSeek 4.1 Flash 12-14' },
  { id: 'muse-ember', label: 'Muse Ember 1.1' },
  { id: 'gpt-astra', label: 'GPT-6.3 Astra' },
  { id: 'ergo', label: 'Ergo' },
  { id: 'gemini-neon', label: 'Gemini Helium' },
];

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function normalizeModels(list) {
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(list) ? list : []) {
    if (!m || typeof m.id !== 'string' || !m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    const item = { id: m.id, label: typeof m.label === 'string' && m.label ? m.label : m.id };
    if (Number.isInteger(m.contextWindow) && m.contextWindow > 0) item.contextWindow = m.contextWindow;
    if (Number.isInteger(m.maxTokens) && m.maxTokens > 0) item.maxTokens = m.maxTokens;
    if (Array.isArray(m.input) && m.input.length) {
      const input = m.input.filter((x) => x === 'text' || x === 'image');
      if (input.length) item.input = input;
    }
    out.push(item);
  }
  return out;
}

function modelsFingerprint(list) {
  return JSON.stringify(list.map((m) => [m.id, m.label, m.contextWindow ?? null, m.maxTokens ?? null, m.input ?? null]));
}

export function apply(ctx, config = {}) {
  const cfg = {
    gatewayPort: Number(config.gatewayPort ?? 17890),
    gatewayHost: config.gatewayHost || '127.0.0.1',
    authBase: config.authBase || 'https://auth.freecode.sh',
    apiBase: config.apiBase || 'https://api.freecode.sh',
    displayName: config.displayName || 'Freecode',
    clientVersion: config.clientVersion || DEFAULT_CLIENT_VERSION,
    contextWindow: Number(config.contextWindow ?? 200000),
    maxTokens: Number(config.maxTokens ?? 32768),
    input: Array.isArray(config.input) ? config.input : ['text'],
    providerId: config.providerId || 'freecode',
    registerProvider: config.registerProvider !== false,
    fallbackModels: Array.isArray(config.fallbackModels) && config.fallbackModels.length ? config.fallbackModels : FALLBACK_MODELS,
    desktopConfigPath: config.desktopConfigPath,
    desktopExe: config.desktopExe,
    desktopHome: config.desktopHome,
    desktopArgs: Array.isArray(config.desktopArgs) ? config.desktopArgs : ['--no-sandbox', '--disable-gpu'],
    desktopPollMs: Math.max(1500, Number(config.desktopPollMs ?? 4000)),
    desktopProbeMs: Math.max(500, Number(config.desktopProbeMs ?? 2500)),
    headlessFallback: config.headlessFallback !== false,
  };

  const logger = {
    info: (...a) => (ctx.logger?.info ? ctx.logger.info(...a) : undefined),
    warn: (...a) => (ctx.logger?.warn ? ctx.logger.warn(...a) : undefined),
    error: (...a) => (ctx.logger?.error ? ctx.logger.error(...a) : undefined),
  };

  // ---- credentials -------------------------------------------------------
  const store = {
    async load() {
      const rec = await ctx.credentials.readRecord(ACCOUNT_KEY);
      if (!rec) return undefined;
      if (rec.kind === 'grant' && rec.payload && typeof rec.payload === 'object') return rec.payload;
      return undefined;
    },
    async save(payload) {
      await ctx.credentials.modifyRecord(ACCOUNT_KEY, async () => ({ kind: 'grant', payload }));
    },
    async clear() {
      await ctx.credentials.deleteRecord(ACCOUNT_KEY);
    },
  };

  const localKey = crypto.randomBytes(32).toString('hex');
  const keyReady = Promise.resolve()
    .then(() => ctx.credentials.set(LOCAL_KEY_REF, localKey))
    .catch((e) => logger.warn('freecode: could not store local gateway key:', e?.message || e));

  // ---- headless client + login manager (fallback) -----------------------
  const client = createFreecodeClient({
    authBase: cfg.authBase,
    apiBase: cfg.apiBase,
    clientVersion: cfg.clientVersion,
  });

  let providerHandle = null;
  let registeredModels = [];
  let modelChain = Promise.resolve();
  let lastModelsFingerprint = '';

  function disposeProvider() {
    if (!providerHandle) return;
    const h = providerHandle;
    providerHandle = null;
    registeredModels = [];
    try {
      h();
    } catch (e) {
      logger.warn('freecode: provider unregister failed:', e?.message || e);
    }
  }

  function applyModels(models) {
    const list = normalizeModels(models);
    modelChain = modelChain
      .then(async () => {
        if (!cfg.registerProvider) return;
        await keyReady;
        if (!list.length) {
          disposeProvider();
          return;
        }
        const profile = {
          displayName: cfg.displayName,
          api: 'anthropic-messages',
          baseURL: gateway.url,
          apiKeyEnv: LOCAL_KEY_REF,
          models: list.map((m) => ({
            id: m.id,
            name: m.label,
            contextWindow: m.contextWindow ?? cfg.contextWindow,
            maxTokens: m.maxTokens ?? cfg.maxTokens,
            input: m.input ?? cfg.input,
          })),
        };
        if (providerHandle) {
          providerHandle.replace(profile);
        } else {
          providerHandle = ctx.piAiProviders.register(cfg.providerId, profile);
        }
        registeredModels = list;
        logger.info(`freecode: registered ${list.length} model(s) under provider "${cfg.providerId}"`);
      })
      .catch((e) => logger.error('freecode: model registration failed:', e?.message || e));
    return modelChain;
  }

  const manager = new LoginManager({
    client,
    store,
    onModels: () => void syncEffectiveModels(),
    onSignedOut: () => void syncEffectiveModels(),
    onChange: () => {},
    logger,
  });

  // ---- desktop relay discovery ------------------------------------------
  let desktopState = { connected: false, info: null, checkedAt: 0 };
  let effectiveSource = 'none';
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function desktopConfigPaths() {
    const extra = [];
    if (cfg.desktopHome) extra.push(`${cfg.desktopHome.replace(/[\\/]+$/, '')}/config/opencode/opencode.json`);
    if (cfg.desktopConfigPath) return [].concat(cfg.desktopConfigPath);
    return desktopConfigCandidates({ extra });
  }

  async function refreshDesktop({ force = false } = {}) {
    const now = Date.now();
    if (!force && desktopState.checkedAt && now - desktopState.checkedAt < cfg.desktopProbeMs) return desktopState;
    const info = readDesktopRelay({ configPath: desktopConfigPaths() });
    let connected = false;
    if (info) connected = await probeDesktopRelay(info);
    desktopState = { connected, info: connected ? info : null, checkedAt: Date.now() };
    return desktopState;
  }

  async function syncEffectiveModels({ forceDesktop = false } = {}) {
    const ds = await refreshDesktop({ force: forceDesktop });
    let list = [];
    let source = 'none';
    if (manager.status === 'signed_in' && manager.models.length) {
      list = manager.models;
      source = 'account';
    } else if (ds.connected && ds.info) {
      list = ds.info.models.length ? ds.info.models : cfg.fallbackModels;
      source = 'desktop';
    }
    const normalized = normalizeModels(list);
    const fp = `${source}|${modelsFingerprint(normalized)}`;
    effectiveSource = source;
    if (fp !== lastModelsFingerprint) {
      lastModelsFingerprint = fp;
      await applyModels(normalized);
    }
    return { source, models: normalized };
  }

  function desktopInfoForUi(ds) {
    return {
      connected: !!ds.connected,
      account: ds.info?.account || null,
      relayOrigin: ds.info?.relayOrigin || null,
      models: ds.info?.models || [],
      configSource: ds.info?.source || null,
    };
  }

  // ---- gateway forwarder -------------------------------------------------
  async function forwardToDesktopRelay(info, body, { signal }) {
    const url = `${info.relayOrigin}/v1/messages`;
    const headers = {
      'content-type': 'application/json',
      accept: body?.stream === true ? 'text/event-stream' : 'application/json',
      'x-api-key': info.relayKey,
      ...makeEngineHeaders(body?.model),
    };
    return fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  }

  async function forwardHeadless(body, { signal, headers }) {
    const attempt = async () => {
      const auth = await manager.getInferenceAuth();
      return client.inferenceRequest(auth, body, { signal, headers });
    };
    let response = await attempt();
    if (response.status === 401) {
      try {
        await response.body?.cancel?.();
      } catch {}
      try {
        await manager.refreshNow();
      } catch (e) {
        if (e instanceof FreecodeError && e.code === 'invalid_grant') {
          await manager.logout();
          throw new FreecodeError('not_signed_in', 'freecode 登录已失效，请重新登录', 401);
        }
        throw e;
      }
      response = await attempt();
    }
    for (let retryCount = 0; response.status === 429 && retryCount < 2; retryCount++) {
      let waitMs = 5000;
      try {
        const parsed = JSON.parse(await response.clone().text());
        const retry = Number(parsed?.retry_after_seconds);
        if (Number.isFinite(retry) && retry > 0) waitMs = Math.min(retry * 1000, 30000);
      } catch {}
      try {
        await response.body?.cancel?.();
      } catch {}
      await sleep(waitMs);
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      response = await attempt();
    }
    return response;
  }

  async function forwardInference(body, { signal, headers }) {
    let headlessError = null;
    if (cfg.headlessFallback && manager.status === 'signed_in') {
      try {
        const response = await forwardHeadless(body, { signal, headers });
        if (response.status !== 403) return response;
        const detail = await response.clone().text().catch(() => '');
        if (!detail.includes('desktop_client_required')) return response;
        try {
          await response.body?.cancel?.();
        } catch {}
        headlessError = new FreecodeError('desktop_client_required', 'freecode 直连推理被拒绝（desktop_client_required）', 403);
      } catch (e) {
        if (signal?.aborted) throw e;
        headlessError = e;
      }
    }
    // Optional fallback: a running freecode Desktop relay (exposes the full
    // Desktop catalog such as muse-ember).
    const ds = await refreshDesktop({ force: true });
    if (ds.connected && ds.info) {
      try {
        const response = await forwardToDesktopRelay(ds.info, body, { signal });
        if (response.status !== 401) return response;
        try {
          await response.body?.cancel?.();
        } catch {}
      } catch (e) {
        if (signal?.aborted) throw e;
      }
      const again = await refreshDesktop({ force: true });
      if (again.connected && again.info) return forwardToDesktopRelay(again.info, body, { signal });
    }
    if (headlessError) throw headlessError;
    if (!cfg.headlessFallback) {
      throw new FreecodeError('desktop_not_connected', '未检测到已登录的 Freecode Desktop，请先启动并登录桌面端', 503);
    }
    if (manager.status !== 'signed_in') {
      throw new FreecodeError('not_signed_in', '请先在设置 → Freecode 里登录 freecode 账号', 401);
    }
    return forwardHeadless(body, { signal, headers });
  }

  const gateway = createGateway({
    host: cfg.gatewayHost,
    port: cfg.gatewayPort,
    localKey,
    forward: forwardInference,
    listModels: () => registeredModels,
    log: (level, ...args) => (logger[level] ? logger[level](...args) : logger.warn(...args)),
  });
  let gatewayStarted = false;
  const gatewayReady = (async () => {
    try {
      await gateway.start();
      gatewayStarted = true;
      logger.info(`freecode: gateway listening on ${gateway.url}`);
    } catch (e) {
      logger.error(`freecode: gateway failed to listen on ${cfg.gatewayHost}:${cfg.gatewayPort}:`, e?.message || e);
    }
  })();

  // ---- desktop app launch ------------------------------------------------
  function launchDesktop() {
    const exe = findDesktopExecutable({ configured: cfg.desktopExe, extra: cfg.desktopExeCandidates });
    if (!exe) {
      return { launched: false, exe: null, error: { code: 'desktop_not_found', message: '找不到 Freecode Desktop，可在插件配置里设置 desktopExe' } };
    }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    if (cfg.desktopHome) env.FREECODE_HOME = cfg.desktopHome;
    try {
      const child = spawn(exe, cfg.desktopArgs, { env, detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      return { launched: true, exe, error: null };
    } catch (e) {
      return { launched: false, exe, error: { code: 'desktop_launch_failed', message: e?.message || String(e) } };
    }
  }

  // ---- owner-only control routes ----------------------------------------
  async function statusPayload({ forceDesktop = false } = {}) {
    await gatewayReady;
    const ds = await refreshDesktop({ force: forceDesktop });
    const eff = await syncEffectiveModels({ forceDesktop });
    const exe = findDesktopExecutable({ configured: cfg.desktopExe, extra: cfg.desktopExeCandidates });
    return {
      ...manager.snapshot(),
      models: eff.models,
      modelsSource: eff.source,
      providerId: cfg.providerId,
      gatewayUrl: gatewayStarted ? `${gateway.url}/v1` : null,
      desktop: desktopInfoForUi(ds),
      desktopExe: exe,
      desktopArgs: cfg.desktopArgs,
    };
  }

  const routes = [
    ['/freecode/ui/status', 'GET', async () => statusPayload()],
    ['/freecode/ui/sync', 'POST', async () => {
      await refreshDesktop({ force: true });
      if (manager.status === 'signed_in') {
        try {
          await manager.sync();
        } catch (e) {
          logger.warn('freecode: headless sync failed:', e?.message || e);
        }
      }
      return statusPayload({ forceDesktop: true });
    }],
    ['/freecode/ui/desktop/launch', 'POST', async () => {
      const ds = await refreshDesktop({ force: true });
      if (ds.connected) return { launched: false, alreadyConnected: true, ...(await statusPayload()) };
      const result = launchDesktop();
      return { ...result, ...(await statusPayload({ forceDesktop: true })) };
    }],
    ['/freecode/ui/login/start', 'POST', async () => ({ ...(await manager.startLogin()), desktop: desktopInfoForUi(await refreshDesktop()) })],
    ['/freecode/ui/login/cancel', 'POST', async () => {
      manager.cancelLogin();
      return { ...manager.snapshot(), desktop: desktopInfoForUi(await refreshDesktop()) };
    }],
    ['/freecode/ui/logout', 'POST', async () => {
      await manager.logout();
      return statusPayload({ forceDesktop: true });
    }],
  ];

  for (const [path, method, run] of routes) {
    ctx.effect(
      () =>
        ctx.webServer.register({
          kind: 'exact',
          auth: 'required',
          path,
          handler: async (req, res, peer) => {
            if (peer?.principal?.kind !== 'owner') {
              return sendJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'owner only' } });
            }
            if (req.method !== method) {
              res.setHeader('allow', method);
              return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: `use ${method}` } });
            }
            try {
              const state = await run();
              return sendJson(res, 200, { ok: true, ...state });
            } catch (e) {
              const status = Number.isInteger(e?.status) && e.status >= 400 && e.status <= 599 ? e.status : 500;
              return sendJson(res, status, {
                ok: false,
                error: { code: e?.code || 'freecode_error', message: e?.message || String(e) },
                ...manager.snapshot(),
              });
            }
          },
        }),
      `freecode: ${method} ${path}`,
    );
  }

  // ---- lifecycle ---------------------------------------------------------
  let disposed = false;
  let desktopTimer = null;
  ctx.effect(
    () => () => {
      disposed = true;
      if (desktopTimer) clearInterval(desktopTimer);
      manager.dispose();
      modelChain = modelChain.then(() => disposeProvider());
      void gateway.close().catch(() => {});
    },
    'freecode: lifecycle',
  );

  // ---- boot --------------------------------------------------------------
  void (async () => {
    await gatewayReady;
    if (!gatewayStarted || disposed) return;
    try {
      await manager.init();
    } catch (e) {
      logger.warn('freecode: session restore failed:', e?.message || e);
    }
    if (disposed) return;
    await syncEffectiveModels({ forceDesktop: true });
    desktopTimer = setInterval(() => {
      void syncEffectiveModels().catch(() => {});
    }, cfg.desktopPollMs);
    desktopTimer.unref?.();
  })();
}
