/**
 * dsh-freecode — Host plugin.
 *
 * 1. Device-code login to freecode with DPoP (no desktop app, no cookie copying).
 * 2. Runs a loopback Anthropic-Messages gateway that forwards to freecode's
 *    direct inference endpoint with DPoP auth.
 * 3. Registers the account's funded models with DSH's pi-ai provider registry.
 * 4. Exposes owner-only /freecode/ui/* routes for the settings page card.
 */
import crypto from 'node:crypto';
import { createFreecodeClient, DEFAULT_CLIENT_VERSION, FreecodeError } from './lib/freecode-client.mjs';
import { LoginManager } from './lib/login-manager.mjs';
import { createGateway } from './lib/gateway.mjs';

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
    out.push({ id: m.id, label: typeof m.label === 'string' && m.label ? m.label : m.id });
  }
  return out;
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

  // ---- client + login manager -------------------------------------------
  const client = createFreecodeClient({
    authBase: cfg.authBase,
    apiBase: cfg.apiBase,
    clientVersion: cfg.clientVersion,
  });

  let providerHandle = null;
  let registeredModels = [];
  let modelChain = Promise.resolve();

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
    const list = normalizeModels(models && models.length ? models : cfg.fallbackModels);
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
            contextWindow: cfg.contextWindow,
            maxTokens: cfg.maxTokens,
            input: cfg.input,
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
    onModels: (models) => void applyModels(models),
    onSignedOut: () => {
      modelChain = modelChain.then(() => disposeProvider());
    },
    onChange: () => {},
    logger,
  });

  // ---- gateway -----------------------------------------------------------
  async function forwardInference(body, { signal, headers }) {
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
    return response;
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

  // ---- owner-only control routes ----------------------------------------
  const routes = [
    ['/freecode/ui/status', 'GET', async () => {
      await gatewayReady;
      return { ...manager.snapshot(), providerId: cfg.providerId, gatewayUrl: gatewayStarted ? `${gateway.url}/v1` : null };
    }],
    ['/freecode/ui/login/start', 'POST', async () => ({ ...(await manager.startLogin()) })],
    ['/freecode/ui/login/cancel', 'POST', async () => {
      manager.cancelLogin();
      return { ...manager.snapshot() };
    }],
    ['/freecode/ui/sync', 'POST', async () => ({ ...(await manager.sync()) })],
    ['/freecode/ui/logout', 'POST', async () => {
      await manager.logout();
      return { ...manager.snapshot() };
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
  ctx.effect(
    () => () => {
      disposed = true;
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
  })();
}
