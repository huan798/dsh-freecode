/**
 * Login + account state machine for the freecode DSH plugin.
 * Transport is injectable (client, store) so it runs under tests without DSH.
 */
import { generateDpopKey, generateInstallationId, isDpopPrivateJwk } from './dpop.mjs';
import { FreecodeError } from './freecode-client.mjs';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class LoginManager {
  constructor({
    client,
    store,
    onModels = () => {},
    onSignedOut = () => {},
    onChange = () => {},
    sleep = defaultSleep,
    now = Date.now,
    logger = console,
    refreshSkewMs = 60_000,
  }) {
    this.client = client;
    this.store = store;
    this.onModels = onModels;
    this.onSignedOut = onSignedOut;
    this.onChange = onChange;
    this.sleep = sleep;
    this.now = now;
    this.logger = logger;
    this.refreshSkewMs = refreshSkewMs;

    this.accessToken = null;
    this.expiresAt = 0;
    this.refreshToken = null;
    this.dpopPrivateJwk = null;
    this.installationId = generateInstallationId();
    this.user = null;
    this.models = [];
    this.defaultModel = '';
    this.status = 'signed_out';
    this.error = null;
    this.pending = null;
    this.generation = 0;
    this.refreshing = null;
    this.inited = false;
    this.disposed = false;
  }

  snapshot() {
    const p = this.pending;
    return {
      status: this.status,
      signedIn: this.status === 'signed_in',
      user: this.user,
      models: this.models,
      defaultModel: this.defaultModel,
      pending: p
        ? {
            userCode: p.userCode,
            verificationUri: p.verificationUri,
            verificationUriComplete: p.verificationUriComplete,
            expiresAt: p.expiresAt,
            intervalSeconds: p.intervalSeconds,
          }
        : null,
      error: this.error,
    };
  }

  _emit() {
    try {
      this.onChange(this.snapshot());
    } catch (e) {
      this.logger.warn?.('freecode: onChange failed:', e?.message || e);
    }
  }

  _setStatus(status) {
    this.status = status;
    this._emit();
  }

  async _saveRecord() {
    if (!this.store) return;
    await this.store.save({
      version: 1,
      refreshToken: this.refreshToken,
      dpopPrivateJwk: this.dpopPrivateJwk,
      installationId: this.installationId,
      user: this.user,
    });
  }

  async _clearStored() {
    try {
      await this.store?.clear();
    } catch (e) {
      this.logger.warn?.('freecode: could not clear stored credentials:', e?.message || e);
    }
  }

  _auth() {
    return {
      accessToken: this.accessToken,
      dpopPrivateJwk: this.dpopPrivateJwk,
      installationId: this.installationId,
    };
  }

  /** Restore a saved session (if any) and refresh it. Safe to call once at startup. */
  async init() {
    if (this.inited) return this.snapshot();
    this.inited = true;
    const rec = await this.store?.load?.();
    if (!rec || typeof rec.refreshToken !== 'string' || !rec.refreshToken || !isDpopPrivateJwk(rec.dpopPrivateJwk)) {
      this.status = 'signed_out';
      this._emit();
      return this.snapshot();
    }
    this.refreshToken = rec.refreshToken;
    this.dpopPrivateJwk = rec.dpopPrivateJwk;
    if (typeof rec.installationId === 'string' && rec.installationId) this.installationId = rec.installationId;
    if (rec.user && typeof rec.user.id === 'string') this.user = rec.user;
    try {
      await this._refreshAccessToken(true);
      await this._loadIdentityAndModels();
      this.status = 'signed_in';
      this.error = null;
      this._emit();
      this.onModels(this.models);
    } catch (e) {
      if (e instanceof FreecodeError && e.code === 'invalid_grant') {
        await this._resetAccount();
        this.status = 'signed_out';
        this.error = { code: 'session_expired', message: 'freecode 登录已失效，请重新登录' };
        this._emit();
      } else {
        this.status = 'error';
        this.error = { code: e?.code || 'auth_failed', message: e?.message || String(e) };
        this._emit();
      }
    }
    return this.snapshot();
  }

  _everythingCleared() {
    this.accessToken = null;
    this.expiresAt = 0;
    this.refreshToken = null;
    this.dpopPrivateJwk = null;
    this.user = null;
    this.models = [];
    this.defaultModel = '';
  }

  async _resetAccount() {
    this._everythingCleared();
    await this._clearStored();
    try {
      this.onSignedOut();
    } catch {}
  }

  _cancelPending() {
    this.generation += 1;
    if (this.pending?.abort) {
      try {
        this.pending.abort.abort();
      } catch {}
    }
    this.pending = null;
  }

  _failPending(code, message) {
    this.pending = null;
    this.status = 'error';
    this.error = { code, message };
    this._emit();
  }

  /** Begin device-code login. Returns the pending snapshot (user code + verification URL). */
  async startLogin() {
    this._cancelPending();
    this.error = null;
    this.status = 'starting';
    this._emit();
    const generation = this.generation;
    const abort = new AbortController();
    const dpop = generateDpopKey();
    let started;
    try {
      started = await this.client.startDeviceLogin({
        signal: abort.signal,
        installationId: this.installationId,
      });
    } catch (e) {
      if (generation === this.generation) {
        this.status = 'error';
        this.error = { code: e?.code || 'auth_failed', message: e?.message || String(e) };
        this._emit();
      }
      throw e;
    }
    if (generation !== this.generation) {
      // Cancelled while we were waiting for the device code.
      return this.snapshot();
    }
    this.pending = {
      generation,
      abort,
      dpopPrivateJwk: dpop.privateJwk,
      deviceCode: started.deviceCode,
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      verificationUriComplete: started.verificationUriComplete,
      expiresAt: started.expiresAt,
      intervalSeconds: started.intervalSeconds,
    };
    this.status = 'pending';
    this._emit();
    void this._poll(generation).catch((e) => {
      if (generation === this.generation) this._failPending(e?.code || 'auth_failed', e?.message || String(e));
    });
    return this.snapshot();
  }

  async _poll(generation) {
    let interval = this.pending?.intervalSeconds || 5;
    while (!this.disposed && generation === this.generation && this.pending) {
      await this.sleep(Math.max(0.001, interval) * 1000);
      if (this.disposed || generation !== this.generation || !this.pending) return;
      if (this.now() > this.pending.expiresAt) {
        this._failPending('expired', '登录码已过期，请重新点击登录');
        return;
      }
      let result;
      try {
        result = await this.client.pollDeviceToken(this.pending.deviceCode, this.pending.dpopPrivateJwk, {
          signal: this.pending.abort.signal,
          installationId: this.installationId,
          intervalSeconds: interval,
        });
      } catch (e) {
        if (generation !== this.generation || this.disposed) return;
        if (e?.name === 'AbortError') return;
        const transient = e?.code === 'network_unavailable' || e?.status === 0 || (Number.isInteger(e?.status) && (e.status >= 500 || e.status === 429));
        if (transient) {
          interval = Math.min(Math.max(interval * 2, 1), 30);
          this.logger.warn?.(`freecode: transient poll failure (${e?.code || e?.status}), retrying in ${interval}s: ${e?.message || e}`);
          continue;
        }
        this._failPending(e?.code || 'auth_failed', e?.message || String(e));
        return;
      }
      if (generation !== this.generation || !this.pending) return;
      if (result.status === 'pending') {
        interval = result.intervalSeconds || interval;
        continue;
      }
      if (result.status === 'denied') {
        this._failPending('access_denied', '已取消 freecode 授权');
        return;
      }
      if (result.status === 'expired') {
        this._failPending('expired', '登录码已过期，请重新点击登录');
        return;
      }
      if (result.status === 'authorized') {
        await this._completeLogin(generation, result);
        return;
      }
    }
  }

  async _completeLogin(generation, result) {
    const dpop = this.pending?.dpopPrivateJwk;
    if (!dpop) return;
    this.accessToken = result.accessToken;
    this.expiresAt = this.now() + result.expiresInSeconds * 1000;
    this.refreshToken = result.refreshToken;
    this.dpopPrivateJwk = dpop;
    this.pending = null;
    this.error = null;
    try {
      await this._saveRecord();
      await this._loadIdentityAndModels();
      if (generation !== this.generation || this.disposed) return;
      this.status = 'signed_in';
      this._emit();
      this.onModels(this.models);
    } catch (e) {
      // Tokens are already saved; the next sync/init can retry the identity lookup.
      await this._saveRecord().catch(() => {});
      this.status = 'error';
      this.error = { code: e?.code || 'auth_failed', message: e?.message || String(e) };
      this._emit();
    }
  }

  async _refreshAccessToken(force = false) {
    if (!this.refreshToken || !this.dpopPrivateJwk) {
      throw new FreecodeError('not_signed_in', '请先登录 Freecode');
    }
    if (!force && this.accessToken && this.now() + this.refreshSkewMs < this.expiresAt) {
      return this.accessToken;
    }
    if (this.refreshing) return this.refreshing;
    const run = (async () => {
      const result = await this.client.refresh(this.refreshToken, this.dpopPrivateJwk, {
        installationId: this.installationId,
      });
      this.accessToken = result.accessToken;
      this.expiresAt = this.now() + result.expiresInSeconds * 1000;
      if (result.refreshToken) this.refreshToken = result.refreshToken;
      await this._saveRecord();
      return this.accessToken;
    })();
    this.refreshing = run;
    try {
      return await run;
    } finally {
      if (this.refreshing === run) this.refreshing = null;
    }
  }

  async _loadIdentityAndModels() {
    const session = await this.client.getSession(this._auth());
    this.user = session.user;
    const funded = await this.client.fundedModels(this._auth());
    this.models = funded.models;
    this.defaultModel = funded.defaultModel || '';
    await this._saveRecord();
  }

  /** Re-fetch the account and the funded model list. */
  async sync() {
    if (!this.refreshToken) throw new FreecodeError('not_signed_in', '请先登录 Freecode');
    await this._refreshAccessToken(false);
    await this._loadIdentityAndModels();
    if (this.status !== 'signed_in') {
      this.status = 'signed_in';
      this._emit();
    } else {
      this._emit();
    }
    this.onModels(this.models);
    return this.snapshot();
  }

  async refreshNow() {
    await this._refreshAccessToken(true);
    return this.snapshot();
  }

  /** Credentials for a model request; refreshes when close to expiry. */
  async getInferenceAuth() {
    if (!this.refreshToken) throw new FreecodeError('not_signed_in', '请先登录 Freecode');
    await this._refreshAccessToken(false);
    return this._auth();
  }

  cancelLogin() {
    this._cancelPending();
    if (this.status === 'pending' || this.status === 'starting') {
      this.status = 'signed_out';
      this.error = null;
      this._emit();
    }
  }

  async logout() {
    const rt = this.refreshToken;
    const key = this.dpopPrivateJwk;
    const installationId = this.installationId;
    this._cancelPending();
    await this._resetAccount();
    this.status = 'signed_out';
    this.error = null;
    this._emit();
    if (rt && key) void this.client.revoke(rt, key, { installationId });
  }

  dispose() {
    this.disposed = true;
    this._cancelPending();
  }
}
