import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateDpopKey,
  generateInstallationId,
  createDpopProof,
  verifyDpopProof,
  dpopAth,
  normalizeHtu,
  isDpopPrivateJwk,
} from '../lib/dpop.mjs';
import crypto from 'node:crypto';

test('dpop key + proof verifies and carries standard claims', () => {
  const { privateJwk, publicJwk } = generateDpopKey();
  assert.equal(isDpopPrivateJwk(privateJwk), true);
  const token = 'access-token-123';
  const proof = createDpopProof({
    privateJwk,
    method: 'post',
    url: 'https://api.freecode.sh/api/workspace/inference/v1/messages?x=1',
    accessToken: token,
    iat: 1700000000,
    jti: 'fixed-jti',
  });
  const { header, payload } = verifyDpopProof(proof);
  assert.equal(header.typ, 'dpop+jwt');
  assert.equal(header.alg, 'ES256');
  assert.equal(header.jwk.kty, 'EC');
  assert.equal(header.jwk.crv, 'P-256');
  assert.equal(header.jwk.x, publicJwk.x);
  assert.equal(header.jwk.y, publicJwk.y);
  assert.equal(header.jwk.d, undefined);
  assert.equal(payload.htm, 'POST');
  assert.equal(payload.htu, 'https://api.freecode.sh/api/workspace/inference/v1/messages');
  assert.equal(payload.iat, 1700000000);
  assert.equal(payload.jti, 'fixed-jti');
  assert.equal(payload.ath, dpopAth(token));
  assert.equal(payload.ath, crypto.createHash('sha256').update(token).digest('base64url'));
});

test('proof for token endpoint has no ath and htu keeps path', () => {
  const { privateJwk } = generateDpopKey();
  const proof = createDpopProof({
    privateJwk,
    method: 'POST',
    url: 'https://auth.freecode.sh/api/auth/oauth2/token?foo=bar',
  });
  const { payload } = verifyDpopProof(proof);
  assert.equal(payload.htu, 'https://auth.freecode.sh/api/auth/oauth2/token');
  assert.equal(payload.ath, undefined);
});

test('tampered proof fails verification', () => {
  const { privateJwk } = generateDpopKey();
  const proof = createDpopProof({ privateJwk, method: 'GET', url: 'https://api.freecode.sh/x' });
  const parts = proof.split('.');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  payload.htm = 'DELETE';
  const tampered = `${parts[0]}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${parts[2]}`;
  assert.throws(() => verifyDpopProof(tampered), /invalid proof signature/);
});

test('normalizeHtu drops query and rejects credentials/hash', () => {
  assert.equal(normalizeHtu('https://a.example/p?q=1'), 'https://a.example/p');
  assert.throws(() => normalizeHtu('https://u:p@a.example/p'), /invalid_dpop_url/);
  assert.throws(() => normalizeHtu('https://a.example/p#frag'), /invalid_dpop_url/);
});

test('installation id matches desktop format', () => {
  const id = generateInstallationId();
  assert.match(id, /^h1_[a-f0-9]{64}$/);
  assert.notEqual(id, generateInstallationId());
});
