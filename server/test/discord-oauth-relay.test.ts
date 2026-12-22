import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { newRelayAttempt, readRelayAttempt, readRelayCookie, redeemRelayTicket, registerRelayAttempt, relayConfig, sealRelayAttempt } from '../src/discord-oauth-relay.js';

const secret = randomBytes(32).toString('base64url');
const env = {
  DISCORD_OAUTH_RELAY_URL: 'https://auth.fbfa.fr',
  DISCORD_OAUTH_RELAY_SITE: 'test-site',
  DISCORD_OAUTH_RELAY_SECRET: secret,
};
const siteOrigin = 'https://test-site.fbfa.fr';
const relay = relayConfig(env, siteOrigin)!;
const callback = 'https://auth.fbfa.fr/discord/connexion/callback';

test('le relais exige un déploiement HTTPS et des identifiants complets', () => {
  assert.equal(relayConfig({}, siteOrigin), null);
  assert.throws(() => relayConfig(env, 'http://localhost:3000'), /HTTPS/);
  assert.throws(() => relayConfig({ ...env, DISCORD_OAUTH_RELAY_SECRET: '' }, siteOrigin), /secret/);
});

test('la tentative est liée au parcours et au cookie signé', () => {
  const attempt = newRelayAttempt('/gestion/');
  const sealed = sealRelayAttempt(relay, 'connexion', attempt);
  assert.deepEqual(readRelayAttempt(relay, 'connexion', sealed), attempt);
  assert.equal(readRelayAttempt(relay, 'verification', sealed), null);
  assert.equal(readRelayAttempt(relay, 'connexion', 'x' + sealed), null);
  assert.equal(readRelayAttempt(relay, 'connexion', sealRelayAttempt(relay, 'connexion', { ...attempt, expires: 0 })), null);
  assert.equal(readRelayCookie('name=a; other=b; name=c', 'name'), undefined);
});

test('le site vérifie l’URI Discord et retrouve le même vérificateur PKCE au retour', async (t) => {
  const attempt = newRelayAttempt('/');
  const ticket = randomBytes(32).toString('base64url');
  const fetchMock = t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    assert.equal(headers.get('X-Relay-Site'), 'test-site');
    assert.equal(headers.get('Authorization'), 'Bearer ' + secret);
    assert.equal(init.redirect, 'error');
    const body = JSON.parse(String(init.body));
    assert.equal(body.flow, 'connexion');
    assert.equal(body.state, attempt.state);
    if (input === env.DISCORD_OAUTH_RELAY_URL + '/v1/attempts') {
      return Response.json({ redirect_uri: callback }, { status: 201 });
    }
    assert.equal(body.ticket, ticket);
    return Response.json({ redirect_uri: callback, code: 'code-discord' });
  });
  const params = await registerRelayAttempt(relay, 'connexion', attempt);
  assert.equal(params.redirect_uri, callback);
  assert.equal(params.code_challenge_method, 'S256');
  assert.equal(params.code_challenge, createHash('sha256').update(attempt.verifier).digest('base64url'));
  assert.deepEqual(await redeemRelayTicket(relay, 'connexion', attempt, ticket), {
    code: 'code-discord', redirectUri: callback, verifier: attempt.verifier,
  });
  fetchMock.mock.mockImplementation(async () => Response.json({ redirect_uri: 'https://ailleurs.test' }, { status: 201 }));
  await assert.rejects(() => registerRelayAttempt(relay, 'connexion', attempt), /Adresse de retour/);
});
