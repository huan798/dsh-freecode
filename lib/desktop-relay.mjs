/**
 * Integration with a running freecode Desktop app.
 *
 * freecode's direct inference API rejects non-desktop clients with
 * `403 desktop_client_required`, even with a valid DPoP token and desktop
 * headers. The official Desktop app exposes a loopback relay
 * (relayOrigin + relayKey) and writes it, together with the signed-in account
 * and funded models, into its opencode config file. This module discovers that
 * config and builds the engine-style headers the relay requires.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

/** Candidate config files, in priority order. */
export function desktopConfigCandidates({ home = os.homedir(), env = process.env, extra = [] } = {}) {
  const list = [];
  if (extra) list.push(...[].concat(extra).filter(Boolean));
  if (env.FREECODE_HOME) list.push(path.join(env.FREECODE_HOME, 'config', 'opencode', 'opencode.json'));
  list.push(path.join(home, '.freecode', 'native', 'desktop', 'config', 'opencode', 'opencode.json'));
  if (env.APPDATA) list.push(path.join(env.APPDATA, 'freecode-desktop', 'config', 'opencode', 'opencode.json'));
  return [...new Set(list.map((p) => path.resolve(p)))];
}

/** Extract relay/account/model info from a parsed opencode.json document. */
export function parseDesktopConfig(cfg, source = '') {
  const plugins = Array.isArray(cfg?.plugins) ? cfg.plugins : [];
  let relayOrigin = '';
  let relayKey = '';
  let account = null;
  for (const p of plugins) {
    const o = p?.options;
    if (o && typeof o.relayOrigin === 'string' && typeof o.relayKey === 'string') {
      relayOrigin = o.relayOrigin;
      relayKey = o.relayKey;
      if (o.account && typeof o.account === 'object') {
        account = { name: String(o.account.name || ''), email: String(o.account.email || '') };
      }
    }
  }
  const provider = cfg?.providers?.freecode;
  if (!relayOrigin && provider?.settings?.baseURL) {
    relayOrigin = String(provider.settings.baseURL).replace(/\/v1\/?$/, '');
    relayKey = typeof provider.settings.apiKey === 'string' ? provider.settings.apiKey : '';
  }
  if (!relayOrigin || !relayKey) return null;
  try {
    const u = new URL(relayOrigin);
    if (u.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return null;
  } catch {
    return null;
  }

  const models = [];
  const seen = new Set();
  const add = (id, label, extra = {}) => {
    if (typeof id !== 'string' || !id || seen.has(id)) return;
    seen.add(id);
    models.push({ id, label: typeof label === 'string' && label ? label : id, ...extra });
  };
  for (const [id, m] of Object.entries(provider?.models || {})) {
    const caps = m?.capabilities;
    add(id, m?.name, {
      ...(Number.isInteger(m?.limit?.context) ? { contextWindow: m.limit.context } : {}),
      ...(Number.isInteger(m?.limit?.output) ? { maxTokens: m.limit.output } : {}),
      ...(Array.isArray(caps?.input) && caps.input.length ? { input: caps.input.filter((x) => x === 'text' || x === 'image') } : {}),
      ...(caps?.tools === true ? { tools: true } : {}),
    });
  }
  for (const p of plugins) {
    for (const m of p?.options?.fundedSubagentModels || []) add(m?.id, m?.label);
  }
  return { source, relayOrigin: relayOrigin.replace(/\/+$/, ''), relayKey, account, models };
}

/** Read and parse the first usable Desktop config file. */
export function readDesktopRelay({ configPath, candidates } = {}) {
  const paths = configPath ? [].concat(configPath) : candidates || desktopConfigCandidates();
  for (const p of paths) {
    let raw;
    try {
      raw = fs.readFileSync(p, 'utf8');
    } catch {
      continue;
    }
    let cfg;
    try {
      cfg = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      continue;
    }
    const info = parseDesktopConfig(cfg, p);
    if (info) return info;
  }
  return null;
}

/** True when the Desktop relay answers an authenticated lightweight GET. */
export async function probeDesktopRelay(info, { fetchImpl = fetch, timeoutMs = 1500 } = {}) {
  if (!info?.relayOrigin || !info?.relayKey) return false;
  try {
    const res = await fetchImpl(`${info.relayOrigin}/model-fallback`, {
      method: 'GET',
      headers: { authorization: `Bearer ${info.relayKey}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    try {
      await res.body?.cancel?.();
    } catch {}
    return res.status === 200 || res.status === 404 || res.status === 405;
  } catch {
    return false;
  }
}

/**
 * Headers the freecode engine sends to the Desktop relay for an Anthropic
 * Messages call. The relay (and upstream) require an engine-shaped
 * conversation/session id, a prompt id, an account turn, and the engine UA.
 */
export function makeEngineHeaders(model, { now = Date.now, userAgent = 'opencode/latest/2.5.1/cli' } = {}) {
  const sessionId = `ses_freecode_chat_${crypto.randomBytes(16).toString('hex')}`;
  const messageId = `msg_${crypto.randomUUID()}`;
  const t = now();
  const headers = {
    'user-agent': userAgent,
    'x-freecode-conversation': sessionId,
    'x-freecode-conversation-created-at': String(t - 1000),
    'x-freecode-engine-session': sessionId,
    'x-freecode-engine-prompt': `${t - 500}:${messageId}`,
    'x-freecode-account-turn': crypto.randomUUID(),
  };
  if (String(model).includes('muse-ember')) headers['x-freecode-ember-turn-id'] = messageId;
  return headers;
}

/** Locate a freecode Desktop executable to launch. */
export function findDesktopExecutable({ configured, env = process.env, extra = [] } = {}) {
  const list = [];
  if (configured) list.push(configured);
  if (env.FREECODE_DESKTOP_EXE) list.push(env.FREECODE_DESKTOP_EXE);
  if (extra) list.push(...[].concat(extra).filter(Boolean));
  if (env.LOCALAPPDATA) {
    list.push(path.join(env.LOCALAPPDATA, 'Programs', 'freecode', 'freecode.exe'));
    list.push(path.join(env.LOCALAPPDATA, 'freecode', 'freecode.exe'));
  }
  if (env.ProgramFiles) list.push(path.join(env.ProgramFiles, 'freecode', 'freecode.exe'));
  for (const p of list) {
    try {
      if (p && fs.statSync(p).isFile()) return path.resolve(p);
    } catch {}
  }
  return null;
}
