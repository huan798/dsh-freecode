#!/usr/bin/env node
/**
 * Standalone proof-of-concept for the headless freecode device login + direct inference.
 * Uses the same lib code the DSH plugin uses, so a green run here means the
 * upstream protocol works before installing anything into DSH.
 *
 *   node scripts/poc.mjs login [--state .freecode-poc.json]
 *   node scripts/poc.mjs status
 *   node scripts/poc.mjs models
 *   node scripts/poc.mjs infer [--model free] [--tools] "你的问题"
 */
import fs from 'node:fs';
import path from 'node:path';
import { createFreecodeClient, FreecodeError } from '../lib/freecode-client.mjs';
import { generateDpopKey, generateInstallationId, isDpopPrivateJwk } from '../lib/dpop.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0] || 'help';

function flag(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}
function hasFlag(name) {
  return argv.includes(`--${name}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const statePath = path.resolve(process.cwd(), flag('state', '.freecode-poc.json'));
const client = createFreecodeClient({ clientVersion: flag('version', '0.1.0-rc.2045') });

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return null;
  }
}
function saveState(state) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(statePath, 0o600);
  } catch {}
}
function requireState() {
  const state = loadState();
  if (!state || !state.refreshToken || !isDpopPrivateJwk(state.dpopPrivateJwk)) {
    console.error(`No saved session at ${statePath}. Run: node scripts/poc.mjs login`);
    process.exit(2);
  }
  return state;
}
function printError(e) {
  if (e instanceof FreecodeError) console.error(`ERROR ${e.code} (status ${e.status}): ${e.message}`, e.details ? JSON.stringify(e.details).slice(0, 600) : '');
  else console.error('ERROR:', e?.stack || e);
}

async function ensureAccess(state) {
  if (state.accessToken && typeof state.expiresAt === 'number' && state.expiresAt - 60_000 > Date.now()) {
    return state;
  }
  const r = await client.refresh(state.refreshToken, state.dpopPrivateJwk, { installationId: state.installationId });
  state.accessToken = r.accessToken;
  state.expiresAt = Date.now() + r.expiresInSeconds * 1000;
  if (r.refreshToken) state.refreshToken = r.refreshToken;
  saveState(state);
  return state;
}
function authOf(state) {
  return { accessToken: state.accessToken, dpopPrivateJwk: state.dpopPrivateJwk, installationId: state.installationId };
}

async function cmdLogin() {
  let state = loadState();
  if (!state) state = {};
  if (!state.installationId) state.installationId = generateInstallationId();
  const dpop = generateDpopKey();
  const start = await client.startDeviceLogin({ installationId: state.installationId });
  console.log('');
  console.log('在浏览器打开下面的链接，用 freecode 账号（GitHub / Google）登录并确认授权：');
  console.log('  ' + start.verificationUriComplete);
  console.log(`授权码：${start.userCode}   （${Math.round(start.expiresIn / 60)} 分钟内有效）`);
  console.log('');
  let interval = start.intervalSeconds;
  const deadline = start.expiresAt;
  for (;;) {
    await sleep(interval * 1000);
    if (Date.now() > deadline) {
      console.error('登录码已过期，请重新运行 login');
      process.exit(1);
    }
    let r;
    try {
      r = await client.pollDeviceToken(start.deviceCode, dpop.privateJwk, { installationId: state.installationId });
    } catch (e) {
      const transient = e?.code === 'network_unavailable' || e?.status === 0 || (Number.isInteger(e?.status) && (e.status >= 500 || e.status === 429));
      if (transient && Date.now() < deadline) {
        interval = Math.min(Math.max(interval * 2, 1), 30);
        console.error(`网络抖动（${e?.message || e}），${interval}s 后重试…`);
        continue;
      }
      printError(e);
      process.exit(1);
    }
    if (r.status === 'pending') {
      interval = r.slowDown ? Math.max(interval + 5, r.intervalSeconds || 10) : r.intervalSeconds || interval;
      continue;
    }
    if (r.status === 'denied') {
      console.error('已拒绝授权');
      process.exit(1);
    }
    if (r.status === 'expired') {
      console.error('登录码已过期，请重新运行 login');
      process.exit(1);
    }
    if (r.status === 'authorized') {
      state = {
        ...state,
        refreshToken: r.refreshToken,
        dpopPrivateJwk: dpop.privateJwk,
        accessToken: r.accessToken,
        expiresAt: Date.now() + r.expiresInSeconds * 1000,
      };
      saveState(state);
      try {
        const session = await client.getSession(authOf(state));
        state.user = session.user;
        const funded = await client.fundedModels(authOf(state));
        state.models = funded.models;
        state.defaultModel = funded.defaultModel;
        saveState(state);
        console.log(`已登录：${session.user.name} <${session.user.email}>`);
        console.log(`可用免费模型（默认 ${funded.defaultModel || 'n/a'}）：`);
        for (const m of funded.models) console.log(`  - ${m.id}  ${m.label}`);
      } catch (e) {
        printError(e);
        console.error('Token 已保存，但读取账号/模型失败；可稍后运行 status 重试。');
        process.exit(1);
      }
      return;
    }
  }
}

async function cmdStatus() {
  const state = await ensureAccess(requireState());
  for (const [label, fn] of [
    ['session', () => client.getSession(authOf(state))],
    ['funded-models', () => client.fundedModels(authOf(state))],
  ]) {
    try {
      const data = await fn();
      if (label === 'session') console.log(`user: ${data.user.name} <${data.user.email}> id=${data.user.id}`);
      else {
        console.log(`defaultModel: ${data.defaultModel || 'n/a'}`);
        for (const m of data.models) console.log(`  - ${m.id}  ${m.label}`);
      }
    } catch (e) {
      printError(e);
      process.exitCode = 1;
    }
  }
}

async function cmdModels() {
  const state = await ensureAccess(requireState());
  const funded = await client.fundedModels(authOf(state));
  console.log(`defaultModel: ${funded.defaultModel || 'n/a'}`);
  for (const m of funded.models) console.log(`  - ${m.id}  ${m.label}`);
}

function readSse(err, done) {
  return new Promise((resolve, reject) => {
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for await (const chunk of err.body) {
          buf += dec.decode(chunk, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            let event = '';
            let data = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (!data) continue;
            let payload;
            try {
              payload = JSON.parse(data);
            } catch {
              continue;
            }
            if (event === 'error' || payload.type === 'error') {
              console.error('\n[upstream error]', JSON.stringify(payload).slice(0, 800));
              continue;
            }
            done(payload);
          }
        }
        resolve();
      } catch (e) {
        reject(e);
      }
    })();
  });
}

async function cmdInfer() {
  const state = await ensureAccess(requireState());
  const model = flag('model', state.defaultModel || 'free');
  const promptParts = argv.slice(1).filter((a, i, arr) => {
    if (a.startsWith('--')) return false;
    const prev = arr[i - 1];
    if (prev && ['--model', '--state', '--version'].includes(prev)) return false;
    return true;
  });
  const prompt = promptParts.join(' ') || '用一句话回答：1+1 等于几？';
  const body = {
    model,
    max_tokens: Number(flag('max-tokens', 512)),
    stream: true,
    messages: [{ role: 'user', content: prompt }],
  };
  if (hasFlag('tools')) {
    body.tools = [
      {
        name: 'get_weather',
        description: 'Get the current weather for a city. Call this when the user asks about weather.',
        input_schema: {
          type: 'object',
          properties: { city: { type: 'string', description: 'City name' } },
          required: ['city'],
        },
      },
    ];
    body.messages = [{ role: 'user', content: prompt }];
  }
  const res = await client.inferenceRequest(authOf(state), body, { signal: AbortSignal.timeout(Number(flag('timeout-ms', 120000))) });
  console.log(`HTTP ${res.status} content-type=${res.headers.get('content-type') || ''} funded-model=${res.headers.get('x-freecode-funded-model') || '(none)'}`);
  if (!res.ok) {
    const text = await res.text();
    console.error(text.slice(0, 1200));
    process.exit(1);
  }
  if (hasFlag('raw')) {
    const text = await res.text();
    console.log(text.slice(0, 4000));
    return;
  }
  let sawText = false;
  await readSse(res, (ev) => {
    if (ev.type === 'message_start') {
      console.log(`[message_start] model=${ev.message?.model || ''} usage=${JSON.stringify(ev.message?.usage || {})}`);
    } else if (ev.type === 'content_block_start') {
      if (ev.content_block?.type === 'tool_use') console.log(`\n[tool_use] ${ev.content_block.name} id=${ev.content_block.id}`);
      else if (ev.content_block?.type === 'thinking') console.log('[thinking]');
    } else if (ev.type === 'content_block_delta') {
      if (ev.delta?.type === 'text_delta') {
        sawText = true;
        process.stdout.write(ev.delta.text || '');
      } else if (ev.delta?.type === 'thinking_delta') {
        process.stdout.write((ev.delta.thinking || '').replace(/\n/g, ' '));
      } else if (ev.delta?.type === 'input_json_delta') {
        process.stdout.write(ev.delta.partial_json || '');
      }
    } else if (ev.type === 'message_delta') {
      console.log(`\n[message_delta] stop_reason=${ev.delta?.stop_reason || ''} usage=${JSON.stringify(ev.usage || {})}`);
    } else if (ev.type === 'message_stop') {
      console.log('\n[message_stop]');
    }
  });
  if (!sawText) console.log('\n(no text_delta received; see events above)');
}

try {
  if (cmd === 'login') await cmdLogin();
  else if (cmd === 'status') await cmdStatus();
  else if (cmd === 'models') await cmdModels();
  else if (cmd === 'infer') await cmdInfer();
  else {
    console.log('Usage:\n  node scripts/poc.mjs login\n  node scripts/poc.mjs status\n  node scripts/poc.mjs models\n  node scripts/poc.mjs infer [--model free] [--tools] "prompt"');
  }
} catch (e) {
  printError(e);
  process.exit(1);
}
