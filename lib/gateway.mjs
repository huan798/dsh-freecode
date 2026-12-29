/**
 * Loopback gateway that speaks the Anthropic Messages protocol to DSH's pi-ai
 * adapter and forwards to freecode's direct inference endpoint.
 */
import http from 'node:http';

function sendJson(res, status, obj) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {}
    return;
  }
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function errorShape(status, type, message) {
  return { type: 'error', error: { type, message } };
}

/**
 * @param {object} opts
 * @param {string} [opts.host]
 * @param {number} opts.port 0 lets the OS pick a port (tests)
 * @param {string} opts.localKey key DSH's provider config sends as x-api-key
 * @param {(body: object, ctx: {signal: AbortSignal, headers: object}) => Promise<Response>} opts.forward
 * @param {() => Array<{id: string, label?: string}>} [opts.listModels]
 * @param {(level: string, ...args: any[]) => void} [opts.log]
 */
export function createGateway({ host = '127.0.0.1', port, localKey, forward, listModels, log = () => {} }) {
  let server;
  let boundPort = port;
  let closed = false;
  const maxBodyBytes = 64 * 1024 * 1024;

  function isAuthorized(req) {
    const key = req.headers['x-api-key'];
    const auth = req.headers.authorization;
    return (typeof key === 'string' && key === localKey) || auth === `Bearer ${localKey}`;
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBodyBytes) {
        const err = new Error('request body too large');
        err.status = 413;
        throw err;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (!isAuthorized(req)) {
      return sendJson(res, 401, errorShape(401, 'authentication_error', 'invalid local gateway key'));
    }

    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
      let models = [];
      try {
        models = (await listModels?.()) || [];
      } catch (e) {
        log('warn', 'gateway model list failed', e?.message || e);
      }
      const data = models.map((m) => ({
        type: 'model',
        id: m.id,
        display_name: m.label || m.id,
        created_at: '2026-01-01T00:00:00Z',
      }));
      return sendJson(res, 200, {
        data,
        has_more: false,
        first_id: data[0]?.id ?? null,
        last_id: data[data.length - 1]?.id ?? null,
      });
    }

    if (req.method === 'POST' && (url.pathname === '/v1/messages' || url.pathname === '/messages')) {
      let raw;
      try {
        raw = await readBody(req);
      } catch (e) {
        return sendJson(res, e?.status || 400, errorShape(e?.status || 400, 'invalid_request_error', e?.message || 'bad request'));
      }
      let body;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return sendJson(res, 400, errorShape(400, 'invalid_request_error', 'request body is not valid JSON'));
      }
      if (!body || typeof body !== 'object' || typeof body.model !== 'string' || !body.model) {
        return sendJson(res, 400, errorShape(400, 'invalid_request_error', 'model is required'));
      }
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        return sendJson(res, 400, errorShape(400, 'invalid_request_error', 'messages must be a non-empty array'));
      }

      const ac = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) ac.abort();
      });

      let upstream;
      try {
        upstream = await forward(body, { signal: ac.signal, headers: req.headers });
      } catch (e) {
        if (ac.signal.aborted || res.writableEnded) return;
        const status = Number.isInteger(e?.status) && e.status >= 400 && e.status <= 599 ? e.status : 502;
        const type = status === 401 || status === 403 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : 'api_error';
        log('warn', 'inference forward failed:', e?.code || '', e?.message || e);
        return sendJson(res, status, errorShape(status, type, e?.message || 'freecode inference failed'));
      }

      const outHeaders = {};
      for (const name of ['content-type', 'cache-control', 'request-id', 'x-request-id']) {
        const value = upstream.headers.get(name);
        if (value) outHeaders[name] = value;
      }
      if (!outHeaders['content-type']) outHeaders['content-type'] = 'application/json';
      res.writeHead(upstream.status, outHeaders);

      if (!upstream.body) {
        res.end();
        return;
      }
      try {
        for await (const chunk of upstream.body) {
          if (res.writableEnded || res.destroyed) break;
          res.write(typeof chunk === 'string' ? chunk : Buffer.from(chunk));
        }
      } catch (e) {
        if (!res.writableEnded) res.destroy();
        return;
      }
      if (!res.writableEnded) res.end();
      return;
    }

    return sendJson(res, 404, errorShape(404, 'not_found_error', `not found: ${req.method} ${url.pathname}`));
  }

  return {
    get port() {
      return boundPort;
    },
    get url() {
      return `http://${host}:${boundPort}`;
    },
    async start() {
      if (server) return;
      if (!localKey) throw new Error('gateway requires a non-empty localKey');
      if (typeof forward !== 'function') throw new TypeError('gateway requires a forward function');
      const s = http.createServer((req, res) => {
        handle(req, res).catch((e) => {
          log('error', 'gateway handler failed:', e?.stack || e);
          if (!res.headersSent) sendJson(res, 500, errorShape(500, 'api_error', 'gateway internal error'));
          else if (!res.writableEnded) res.end();
        });
      });
      s.requestTimeout = 0;
      await new Promise((resolve, reject) => {
        s.once('error', reject);
        s.listen(port ?? 0, host, () => {
          s.removeListener('error', reject);
          boundPort = s.address().port;
          resolve();
        });
      });
      server = s;
    },
    async close() {
      if (!server || closed) return;
      closed = true;
      const s = server;
      server = undefined;
      await new Promise((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections?.();
      });
    },
  };
}
