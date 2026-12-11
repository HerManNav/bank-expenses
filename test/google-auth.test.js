import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import Worker from '../worker/index.js';
import { openSession } from '../worker/auth.js';
import { seal, vaultKey } from '../worker/vault.js';

const origin = 'https://bank-expenses.test';
const clientId = 'bankexpenses-owner.apps.googleusercontent.com';
const ownerSubject = '100123456789012345678';
const browserCookie = (response, name) => response.headers.getSetCookie().find(value =>
  value.startsWith(`__Host-bankexpenses-${name}=`))?.split(';', 1)[0];

test('Google links once to the owner and signs in in the same browser without moving the archive', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const migration = new URL('../migrations/', import.meta.url);
  for (const name of readdirSync(migration).filter(name => /^000[1-4]_.*\.sql$/.test(name)).sort())
    sqlite.exec(readFileSync(new URL(name, migration), 'utf8'));
  const DB = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      let params = [];
      return {
        bind(...args) { params = args.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value); return this; },
        first: async () => stmt.get(...params),
        all: async () => ({results: stmt.all(...params)}),
        run: () => ({meta: stmt.run(...params)}),
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const results = statements.map(stmt => stmt.run()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const env = {DB, APP_ORIGIN: origin, AUTH_KEY: Buffer.alloc(32, 1).toString('base64'),
    DATA_KEY: Buffer.alloc(32, 2).toString('base64'), SIGNUP_LIMITER: {limit: async () => ({success: true})}};
  const request = (path, {method = 'GET', cookies = [], body, requestOrigin = origin} = {}) =>
    Worker.fetch(new Request(new URL(path, origin), {method, headers: {cookie: cookies.filter(Boolean).join('; '),
      ...(method === 'POST' ? {origin: requestOrigin} : {})}, body: body === undefined ? undefined : JSON.stringify(body)}), env);
  const post = (path, options) => request(path, {method: 'POST', ...options});
  const getText = async (path, options) => (await request(path, options)).text();
  const oldPasskey = ['passkey-id', 'registered-public-key', 17];
  sqlite.prepare('INSERT INTO owner_auth VALUES (1, ?, ?, ?)').run(...oldPasskey);
  const slot = '2026-09';
  const rows = [['existing-row', [`${slot}-02`, -4200, '', 'Existing transaction']]];
  const encrypted = await seal(await vaultKey(env), `month:${slot}`, rows);
  sqlite.prepare('INSERT INTO months VALUES (?, ?)').run(slot, new Uint8Array(encrypted));
  const passkeyCookie = await openSession(DB, 'owner', 'existing-owner-session');
  assert.match(passkeyCookie, /; Max-Age=43200$/);
  const ownerSession = passkeyCookie.split(';', 1)[0];
  const guestSession = (await openSession(DB, crypto.randomUUID(), 'existing-guest-session')).split(';', 1)[0];
  const archivePath = `/api/month?month=${slot}`;
  const archive = await request(archivePath, {cookies: [ownerSession]});
  assert.equal(archive.status, 200);
  const oldArchive = await archive.json();
  assert.match(JSON.stringify(oldArchive), /Existing transaction/);
  sqlite.exec(readFileSync(new URL('0005_owner_google.sql', migration), 'utf8'));

  assert.equal((await post('/auth/google/start', {body: {}})).status, 404);
  Object.assign(env, {GOOGLE_SIGNIN_CLIENT_ID: clientId, GOOGLE_SIGNIN_CLIENT_SECRET: 'test-secret'});
  assert.match(await getText('/'), /id="google-start" hidden/);
  const ownerPage = await request('/', {cookies: [ownerSession]});
  assert.equal(ownerPage.headers.get('referrer-policy'), 'same-origin');
  assert.match(await ownerPage.text(), /id="google-link-owner" method="post" action="\/auth\/google\/link">/);
  const guestPage = await request('/', {cookies: [guestSession]});
  assert.equal(guestPage.headers.get('referrer-policy'), 'no-referrer');
  assert.match(await guestPage.text(), /id="google-link-owner" hidden/);
  assert.equal((await post('/auth/google/link', {cookies: [guestSession]})).status, 403);
  assert.equal((await post('/auth/google/link', {cookies: [ownerSession], requestOrigin: 'https://other.test'})).status, 403);
  assert.equal((await post('/auth/google/link', {cookies: [ownerSession], requestOrigin: 'null'})).status, 403);

  const keys = generateKeyPairSync('rsa', {modulusLength: 2048});
  const pub = {...keys.publicKey.export({format: 'jwk'}), kid: 'google-test-key', alg: 'RS256', use: 'sig'};
  const issued = new Map();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'manual');
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({keys: [pub]});
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(init.body.get('client_secret'), 'test-secret');
    assert.equal(init.body.get('redirect_uri'), `${origin}/auth/google/callback`);
    const data = issued.get(init.body.get('code'));
    assert.ok(data);
    issued.delete(init.body.get('code'));
    assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'), data.challenge);
    if (data.providerRedirect) return Response.redirect('https://other.test/', 302);
    const now = Math.floor(Date.now() / 1000);
    const claim = {iss: 'https://accounts.google.com', aud: clientId, sub: ownerSubject,
      iat: now, exp: now + 60, nonce: data.nonce, ...data.claims};
    const body = [{kid: pub.kid, alg: pub.alg}, claim]
      .map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
    const signature = data.corrupt ? Buffer.alloc(256) : sign('sha256', Buffer.from(body), keys.privateKey);
    return Response.json({id_token: `${body}.${signature.toString('base64url')}`});
  });
  const callback = async (authorization, {cookies = [], claims, corrupt = false, foreignState = false, providerRedirect = false} = {}) => {
    const location = authorization.headers.get('content-type').includes('application/json') ? (await authorization.clone().json()).url
      : /id="google-authorize" href="([^"]+)"/.exec(await authorization.clone().text())?.[1].replaceAll('&amp;', '&');
    const url = new URL(location);
    assert.equal(url.origin, 'https://accounts.google.com');
    assert.equal(url.searchParams.get('scope'), 'openid email');
    const code = crypto.randomUUID();
    issued.set(code, {claims, corrupt, providerRedirect, nonce: url.searchParams.get('nonce'), challenge: url.searchParams.get('code_challenge')});
    return request(`/auth/google/callback?${new URLSearchParams({code, state: foreignState ? 'wrong' : url.searchParams.get('state')})}`,
      {cookies: [...cookies, browserCookie(authorization, 'google-oauth')]});
  };

  const link = await post('/auth/google/link', {cookies: [ownerSession]});
  assert.equal(link.status, 200);
  assert.match(await link.clone().text(), /id="google-link">/);
  assert.equal((await callback(link, {cookies: [guestSession]})).headers.get('location'), '/?google=retry&issue=owner-session');
  assert.equal((await callback(link, {cookies: [ownerSession], foreignState: true})).headers.get('location'), '/?google=retry&issue=request');
  assert.equal((await callback(link, {cookies: [ownerSession], providerRedirect: true})).headers.get('location'), '/?google=retry&issue=exchange');
  const rejectedLink = await callback(link, {cookies: [ownerSession], claims: {nonce: 'wrong'}});
  assert.equal(rejectedLink.headers.get('location'), '/?google=retry&issue=nonce');
  assert.match(await getText(rejectedLink.headers.get('location'), {cookies: [ownerSession]}),
    /Google returned a verification value for a different request/);
  assert.equal((await callback(link, {cookies: [ownerSession]})).headers.get('location'), '/?google=linked');
  assert.equal((await post('/auth/google/link', {cookies: [ownerSession]})).status, 403);
  assert.equal((await request('/', {cookies: [ownerSession]})).headers.get('referrer-policy'), 'no-referrer');
  assert.match(await getText('/'), /id="google-start">/);
  assert.match(await getText('/'), /Sign in with a passkey/);

  const begin = async (body = {}) => {
    const authorization = await post('/auth/google/start', {body});
    assert.equal(authorization.status, 200);
    assert.equal(new URL((await authorization.clone().json()).url).origin, 'https://accounts.google.com');
    return {authorization, browser: browserCookie(authorization, 'google-request')};
  };
  assert.equal((await post('/auth/google/start', {body: {}, requestOrigin: 'https://other.test'})).status, 403);
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const intended = await begin();
  const wrongBrowser = await begin();
  const badClaims = [{sub: 'other-google-account'}, {aud: 'another-client'}, {nonce: 'wrong'}, {exp: 1}];
  for (const claims of badClaims) {
    const failed = await callback(intended.authorization, {cookies: [intended.browser], claims});
    assert.equal(failed.headers.get('location'), '/?google=retry');
    assert.equal(browserCookie(failed, 'session'), undefined);
  }
  for (const rejected of [{}, {cookies: [wrongBrowser.browser]}, {cookies: [intended.browser], corrupt: true}]) {
    const failed = await callback(intended.authorization, rejected);
    assert.equal(failed.headers.get('location'), '/?google=retry');
    assert.equal(browserCookie(failed, 'session'), undefined);
  }
  const complete = () => callback(intended.authorization, {cookies: [intended.browser]});
  const results = await Promise.all([complete(), complete()]);
  assert.deepEqual(results.map(result => result.headers.get('location')).sort(), ['/', '/?google=retry']);
  const owner = browserCookie(results.find(result => result.headers.get('location') === '/'), 'session');
  assert.ok(owner);
  assert.deepEqual(await (await request(archivePath, {cookies: [owner]})).json(), oldArchive);
  assert.deepEqual(await (await request(archivePath, {cookies: [ownerSession]})).json(), oldArchive);
  assert.deepEqual(Object.values(sqlite.prepare('SELECT credential_id, public_key, counter FROM owner_auth').get()), oldPasskey);
  assert.equal(sqlite.prepare('SELECT google_subject FROM owner_auth').get().google_subject, ownerSubject);

  env.GOOGLE_SIGNIN_ONLY = 'true';
  const googleOnlyPage = await getText('/');
  assert.match(googleOnlyPage, /data-mode="google"/);
  assert.match(googleOnlyPage, /id="google-start">/);
  assert.doesNotMatch(googleOnlyPage, /Sign in with a passkey|Create my passkey|google-handoff|Approval code|Copy link/);
  assert.equal((await request('/auth/google/authorize')).status, 404);
  assert.equal((await request('/auth/google/approved')).status, 404);
  assert.equal((await post('/auth/google/finish', {body: {}})).status, 404);
  assert.equal((await post('/auth/passkey/options', {body: {}})).status, 404);
  assert.equal((await post('/auth/passkey/verify', {body: {}})).status, 404);
  assert.equal((await request(archivePath, {cookies: [ownerSession]})).status, 403);
  assert.equal((await request('/api/status', {cookies: [guestSession]})).status, 403);
  assert.equal((await post('/api/invite', {cookies: [owner]})).status, 404);
  assert.equal((await (await request('/api/status', {cookies: [owner]})).json()).canInvite, false);
  assert.deepEqual(await (await request(archivePath, {cookies: [owner]})).json(), oldArchive);

  const workspace = crypto.randomUUID();
  const direct = await begin({workspace});
  const directResponse = await callback(direct.authorization, {cookies: [direct.browser]});
  assert.equal(directResponse.headers.get('location'), `/?workspace=${workspace}`);
  const directSession = browserCookie(directResponse, 'session');
  assert.ok(directSession);
  const day = 24 * 60 * 60;
  const directCookie = directResponse.headers.getSetCookie().find(value => value.startsWith(`${directSession};`));
  assert.equal(directCookie, `${directSession}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${30 * day}`);

  t.mock.timers.tick(29 * day * 1000);
  assert.deepEqual(await (await request(archivePath, {cookies: [directSession]})).json(), oldArchive);
  const logout = await post('/auth/logout', {cookies: [directSession]});
  assert.equal(logout.status, 204);
  assert.ok(logout.headers.getSetCookie().includes('__Host-bankexpenses-session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'));
  assert.equal((await request(archivePath, {cookies: [directSession]})).status, 403);

  t.mock.timers.tick(day * 1000 - 1);
  assert.equal((await request(archivePath, {cookies: [owner]})).status, 200);
  t.mock.timers.tick(1);
  assert.equal((await request(archivePath, {cookies: [owner]})).status, 403);
  assert.equal((await post('/auth/passkey/logout', {cookies: [owner]})).status, 204);
});
