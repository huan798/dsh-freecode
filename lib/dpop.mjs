/**
 * DPoP (RFC 9449) key generation and proof signing for freecode's OAuth flow.
 * Uses only node:crypto. Keys are P-256 / ES256 and exported as JWKs.
 */
import crypto from 'node:crypto';

const B64 = (buf) => Buffer.from(buf).toString('base64url');

/** Create a fresh ES256 DPoP key pair. */
export function generateDpopKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const priv = privateKey.export({ format: 'jwk' });
  const pub = publicKey.export({ format: 'jwk' });
  return {
    privateJwk: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y, d: priv.d },
    publicJwk: { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y },
  };
}

export function isDpopPrivateJwk(jwk) {
  return !!jwk
    && typeof jwk === 'object'
    && jwk.kty === 'EC'
    && jwk.crv === 'P-256'
    && typeof jwk.x === 'string'
    && typeof jwk.y === 'string'
    && typeof jwk.d === 'string';
}

export function publicJwkOf(privateJwk) {
  return { kty: 'EC', crv: 'P-256', x: privateJwk.x, y: privateJwk.y };
}

/** htu = origin + pathname (no query, no fragment), like the desktop client. */
export function normalizeHtu(url) {
  const u = new URL(url);
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.hash) {
    throw new TypeError('invalid_dpop_url');
  }
  return `${u.origin}${u.pathname}`;
}

export function dpopAth(accessToken) {
  return B64(crypto.createHash('sha256').update(accessToken).digest());
}

/**
 * Build a DPoP proof JWT.
 * @param {object} opts
 * @param {object} opts.privateJwk ES256 private JWK (with d)
 * @param {string} opts.method HTTP method
 * @param {string} opts.url full request URL
 * @param {string} [opts.accessToken] access token for resource requests (adds `ath`)
 * @param {number} [opts.iat] seconds since epoch
 * @param {string} [opts.jti]
 * @returns {string} signed compact JWT
 */
export function createDpopProof({ privateJwk, method, url, accessToken, iat, jti = crypto.randomUUID() }) {
  if (!isDpopPrivateJwk(privateJwk)) throw new TypeError('invalid_dpop_private_jwk');
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwkOf(privateJwk) };
  const payload = {
    htm: String(method || 'GET').toUpperCase(),
    htu: normalizeHtu(url),
    iat: iat ?? Math.floor(Date.now() / 1000),
    jti: String(jti),
  };
  if (accessToken) payload.ath = dpopAth(accessToken);
  const input = `${B64(JSON.stringify(header))}.${B64(JSON.stringify(payload))}`;
  const key = crypto.createPrivateKey({ key: privateJwk, format: 'jwk' });
  const signature = crypto.sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  return `${input}.${B64(signature)}`;
}

/** Verify a proof we produced or received (used by tests and the mock server). */
export function verifyDpopProof(proof) {
  const parts = String(proof || '').split('.');
  if (parts.length !== 3) throw new Error('malformed proof');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (header.typ !== 'dpop+jwt' || header.alg !== 'ES256') throw new Error('unsupported proof header');
  const pub = crypto.createPublicKey({ key: header.jwk, format: 'jwk' });
  const ok = crypto.verify('sha256', Buffer.from(`${parts[0]}.${parts[1]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('invalid proof signature');
  return { header, payload };
}

/** Generate a freecode-style installation id: h1_<sha256(random uuid)>. */
export function generateInstallationId() {
  return `h1_${crypto.createHash('sha256').update(crypto.randomUUID()).digest('hex')}`;
}
