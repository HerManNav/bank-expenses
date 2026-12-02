import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import Worker from '../worker/index.js';
import { lease, readVault, seal, unseal, vaultKey, writeVault } from '../worker/vault.js';
import { collect, madrid, sync } from '../worker/sync.js';
import { workbook } from '../public/excel.js';
import { DEFAULT_RULES, reportRules, summarize } from '../public/spending.js';
import { banking } from '../worker/banking.js';

const origin = 'https://bank-expenses.test';
const hash = value => createHash('sha256').update(value).digest();
const token = () => crypto.getRandomValues(new Uint8Array(32)).toBase64({alphabet: 'base64url', omitPadding: true});
const sessionName = '__Host-bankexpenses-session';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  for (const migration of ['0001_init.sql', '0002_owner_auth.sql'])
    sqlite.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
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
  const env = {DB, DATA_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64(), APP_ORIGIN: origin,
    AUTH_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64()};
  return {env, DB};
}

const row = (date, overrides = {}) => ({status: 'BOOK', booking_date: date, credit_debit_indicator: 'DBIT',
  transaction_amount: {currency: 'EUR', amount: '26.49'}, remittance_information: ['Mercadona'], ...overrides});

test('requires a fresh owner passkey, expected origin and a live session', async () => {
  const {env} = fixture();
  const code = token();
  env.OWNER_SETUP = `${hash(code).toString('hex')}.${Date.now() + 60_000}`;
  const get = (path, headers) => Worker.fetch(new Request(`${origin}${path}`, {headers}), env);
  const post = (path, body, cookie, requestOrigin = origin) => Worker.fetch(new Request(`${origin}${path}`, {
    method: 'POST', headers: {origin: requestOrigin, cookie: cookie ?? ''}, body: JSON.stringify(body),
  }), env);
  const auth = (path, body, cookie, requestOrigin) => post(`/auth/passkey/${path}`, body, cookie, requestOrigin);
  const clientCookie = response => response.headers.getSetCookie()[0].split(';', 1)[0];
  assert.match(await (await get('/')).text(), /data-mode="setup"/);
  assert.equal((await get('/api/status', {cookie: `${sessionName}=${token()}`})).status, 403);
  assert.equal((await get('/app.js')).status, 403);
  assert.equal((await get('/auth/callback')).status, 403);
  assert.equal((await Worker.fetch(new Request('https://other.example.test/'), env)).status, 403);
  assert.equal((await auth('options', {code: token()})).status, 403);
  assert.equal((await auth('options', {code}, '', 'https://other.test')).status, 403);

  const registration = await auth('options', {code});
  const creation = (await registration.json()).publicKey;
  assert.equal(creation.authenticatorSelection.userVerification, 'required');
  const authenticator = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
  const {x, y} = authenticator.publicKey.export({format: 'jwk'});
  const credential = Buffer.from(token(), 'base64url');
  const id = credential.toString('base64url');
  const rpHash = hash('bank-expenses.test');
  const clientData = (type, challenge) => Buffer.from(JSON.stringify({type, challenge, origin}));
  const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x, 'base64url'),
    Buffer.from('225820', 'hex'), Buffer.from(y, 'base64url')]);
  // CBOR encodes the standard none attestation with this authenticator's ES256 public key.
  const registeredData = Buffer.concat([rpHash, Buffer.from([0x45]), Buffer.alloc(20), Buffer.from([0, 32]), credential, cose]);
  const attestation = Buffer.concat([Buffer.from('a363666d74646e6f6e656761747453746d74a068617574684461746158', 'hex'),
    Buffer.from([registeredData.length]), registeredData]);
  const registerResponse = {id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: {
    clientDataJSON: clientData('webauthn.create', creation.challenge).toString('base64url'),
    attestationObject: attestation.toString('base64url'),
  }};
  const registrationCookie = clientCookie(registration);
  assert.equal((await auth('verify', {response: registerResponse, code}, registrationCookie + 'a')).status, 403);
  const enrolled = await auth('verify', {response: registerResponse, code}, registrationCookie);
  assert.equal(enrolled.status, 204);
  assert.match(enrolled.headers.getSetCookie()[0], /Secure; HttpOnly; SameSite=Lax/);
  const firstSession = clientCookie(enrolled);
  assert.match(await (await get('/', {cookie: firstSession})).text(), /Spending by category/);
  assert.equal((await post('/api/nightly', {}, firstSession, 'https://other.test')).status, 403);
  assert.equal((await auth('verify', {response: registerResponse, code}, registrationCookie)).status, 403);
  assert.equal((await auth('logout', {}, firstSession)).status, 204);
  assert.equal((await get('/api/status', {cookie: firstSession})).status, 403);
  assert.match(await (await get('/')).text(), /data-mode="login"/);

  const login = await auth('options', {});
  const loginCookie = clientCookie(login);
  const {publicKey: requestOptions} = await login.json();
  const client = clientData('webauthn.get', requestOptions.challenge);
  const assertion = flags => {
    const data = Buffer.concat([rpHash, Buffer.from([flags]), Buffer.alloc(4)]);
    const signature = sign('sha256', Buffer.concat([data, hash(client)]), authenticator.privateKey);
    return {id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: {
      clientDataJSON: client.toString('base64url'), authenticatorData: data.toString('base64url'),
      signature: signature.toString('base64url'),
    }};
  };
  assert.equal((await auth('verify', {response: assertion(0x01)}, loginCookie)).status, 403);
  const proof = {response: assertion(0x05)};
  const signedIn = await auth('verify', proof, loginCookie);
  assert.equal(signedIn.status, 204);
  const session = clientCookie(signedIn);
  assert.equal((await get('/api/status', {cookie: session})).status, 200);
  assert.equal((await auth('logout', {}, session)).status, 204);
  assert.equal((await auth('verify', proof, loginCookie)).status, 403);
});

test('runs at 01:00 Madrid in both seasons', () => {
  assert.deepEqual(madrid(new Date('2026-12-01T00:00:00Z')), {day: '2026-12-01', hour: 1});
  assert.deepEqual(madrid(new Date('2026-07-01T23:00:00Z')), {day: '2026-07-02', hour: 1});
  assert.equal(madrid(new Date('2026-07-02T00:00:00Z')).hour, 2);
  assert.equal(madrid(new Date('2026-12-01T23:00:00Z')).hour, 0);
});

test('authenticated ciphertext cannot be moved between records', async () => {
  const {env} = fixture();
  const key = await vaultKey(env);
  const encrypted = await seal(key, 'month:a', {test: 'sensitive'});
  assert.deepEqual(await unseal(key, 'month:a', encrypted), {test: 'sensitive'});
  await assert.rejects(unseal(key, 'month:b', encrypted));
  assert.ok(!new TextDecoder().decode(encrypted).includes('sensitive'));
});

test('a concurrent operation cannot acquire the sync lease', async () => {
  const {DB} = fixture();
  await lease(DB, async () => assert.rejects(lease(DB, async () => {}), /Another banking operation/));
  assert.equal(await lease(DB, async () => true), true);
});

test('banking setup rejects payment scope and never follows provider redirects', async t => {
  const keys = await crypto.subtle.generateKey({name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify']);
  const {env} = fixture();
  env.ENABLE_BANKING_APP_ID = crypto.randomUUID();
  env.ENABLE_BANKING_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toBase64()}\n-----END PRIVATE KEY-----`;
  let upstream = Response.json({environment: 'PRODUCTION', active: true, services: ['AIS', 'PIS'],
    redirect_urls: [`${origin}/auth/callback`]});
  const stub = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.enablebanking.com');
    assert.equal(url.pathname, '/application');
    assert.equal(init.redirect, 'manual');
    return upstream;
  });
  const client = await banking(env);
  await assert.rejects(client.check(), /AIS/);
  upstream = Response.redirect('https://untrusted.example.test/receive', 302);
  await assert.rejects(client.check(), /unexpected redirect/);
  assert.equal(stub.mock.callCount(), 2);
});

test('banking approval accepts the documented Enable Banking AIS hosts', async t => {
  const {privateKey} = generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
  });
  const client = await banking({
    APP_ORIGIN: origin, ENABLE_BANKING_APP_ID: crypto.randomUUID(), ENABLE_BANKING_PRIVATE_KEY: privateKey,
  });
  let approvalUrl;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.enablebanking.com');
    if (url.pathname === '/aspsps') return Response.json({aspsps: [
      {name: 'ING', country: 'ES', psu_types: ['personal'], maximum_consent_validity: 15_552_000},
    ]});
    assert.equal(url.pathname, '/auth');
    assert.equal(init.method, 'POST');
    return Response.json({url: approvalUrl});
  });
  for (const host of ['auth.enablebanking.com', 'tilisy.enablebanking.com']) {
    approvalUrl = `https://${host}/ais/start?sessionid=synthetic`;
    assert.deepEqual(await client.start('state'), {url: approvalUrl, bank: 'ING'});
  }
  for (approvalUrl of [
    'https://tilisy.enablebanking.com.example.test/ais/start',
    'https://user@tilisy.enablebanking.com/ais/start',
    'http://tilisy.enablebanking.com/ais/start',
    'https://tilisy.enablebanking.com/pis/start',
  ]) await assert.rejects(client.start('state'), /unexpected approval link/);
});

test('retries deduplicate references while preserving identical unreferenced purchases', () => {
  const date = '2026-12-01';
  const ref = row(date, {entry_reference: 'stable'});
  const records = collect([row(date), row(date), ref, ref, row(date, {status: 'PDNG'})], date, date);
  assert.deepEqual(summarize([...records.values()], DEFAULT_RULES).groups,
    [{name: 'Food & drink', cents: 7947, categories: [{name: 'Groceries', cents: 7947}]}]);
  assert.throws(() => collect([ref, {...ref, remittance_information: ['Cafe']}], date, date));
});

test('spending groups keep meal subscriptions and fuel distinct and flag uncertain debits for review', () => {
  const date = '2026-11-18';
  const rules = reportRules([{category: 'Groceries', contains: ['wetaca', 'mercadona']}]);
  const report = summarize([
    [date, -5500, 'WETACA', 'Monthly meals'],
    [date, -2300, 'Mercadona', ''],
    [date, -6000, 'Estación de servicio Repsol', ''],
    [date, -90000, '', 'Traspaso entre cuentas propias'],
    [date, -70000, '', 'TRASPASO A CUENTA NÓMINA'],
    [date, -7000, '', 'Transferencia emitida', {ownAccount: true}],
    [date, -3600, 'School', 'Transferencia emitida'],
    [date, -1200, 'Consultant', 'Traspaso interno', {decision: false}],
    [date, -2900, 'Private recipient', 'Payment', {decision: true}],
  ], rules);
  assert.equal(report.total, 18_600);
  assert.equal(report.internalTotal, 169_900);
  assert.equal(report.possibleTotal, 3600);
  assert.deepEqual(report.transactions[0].tags, ['Subscription', 'Delivery']);
  assert.equal(report.transactions[0].category, 'Meal subscriptions');
  assert.equal(report.transactions[1].category, 'Groceries');
  assert.equal(report.transactions[2].category, 'Fuel');
  assert.equal(report.transactions[6].kind, 'spending');
  assert.equal(report.transactions[7].kind, 'spending');
  assert.equal(report.transactions[8].kind, 'internal');
  assert.ok(reportRules({rules: []}).length === 0);
});

test('transfer review saves masked owned accounts and preserves a legacy decision after history refresh', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const today = new Date();
  const date = new Date(today.getTime() - 40 * 86_400_000).toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  const revision = new Date(today.getTime() - 86_400_000).toISOString();
  const history = ['ref:legacy', [date, -2649, '', 'Transferencia emitida']];
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)')
    .bind(month, await seal(key, `month:${month}`, [history])).run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(revision).run();
  await writeVault(DB, key, 'connection', {account: 'test', uid: 'uid', expires: '9998-12-31T23:59:59Z'});
  const ownIban = 'DE89370400440532013000';
  const session = token();
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires) VALUES (?, ?, ?)')
    .bind(hash(session).toString('hex'), token(), Date.now() + 60_000).run();
  const cookie = `${sessionName}=${session}`;
  const post = (path, body) => Worker.fetch(new Request(origin + path, {method: 'POST', headers: {cookie, origin},
    body: JSON.stringify(body)}), env);
  const getMonth = async () => (await Worker.fetch(new Request(`${origin}/api/month?month=${month}`, {headers: {cookie}}), env)).json();
  const registered = await post('/api/own-accounts', {iban: 'DE89 3704 0044 0532 0130 00'});
  assert.deepEqual(await registered.json(), {accounts: ['DE •••• 3000']});
  assert.equal((await post('/api/own-accounts', {iban: ownIban + '1'})).status, 400);
  assert.equal((await post('/api/transfer-review', {month, revision: 'stale', index: 0, decision: true})).status, 400);
  assert.equal((await post('/api/transfer-review', {month, revision, index: 0, decision: true})).status, 200);
  assert.equal((await getMonth())[0][4].decision, true);

  const providerRow = row(date, {remittance_information: ['Transferencia emitida'], entry_reference: 'legacy',
    creditor_account: {iban: ownIban}, bank_transaction_code: {description: 'Transferencia emitida'}});
  const factory = async () => ({check: async () => {}, pages: async function* (_uid, from) {
    assert.ok(from <= date);
    yield [providerRow];
  }});
  await sync(env, key, null, factory, true);
  const refreshed = await getMonth();
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0][4].ownAccount, true);
  assert.equal(refreshed[0][4].decision, true);
  assert.ok(!JSON.stringify(refreshed).includes(ownIban));
  assert.equal(summarize(refreshed, DEFAULT_RULES).total, 0);
  const latest = (await DB.prepare('SELECT last_sync FROM sync_state WHERE id = 1').first()).last_sync;
  assert.equal((await post('/api/transfer-review', {month, revision: latest, index: 0, decision: false})).status, 200);
  assert.equal(summarize(await getMonth(), DEFAULT_RULES).total, 2649);
  assert.equal((await post('/api/transfer-review', {month, revision: latest, index: 0, decision: null})).status, 200);
  assert.equal(summarize(await getMonth(), DEFAULT_RULES).total, 0);
});

test('sync writes an encrypted snapshot and preserves it when a later page fails', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const date = new Date().toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  await writeVault(DB, key, 'connection', {account: 'test', uid: 'uid', expires: '9998-12-31T23:59:59Z'});
  assert.equal((await readVault(DB, key, 'connection')).account, 'test');
  const factory = async () => ({check: async () => {}, pages: async function* () { yield [row(date, {entry_reference: 'a'})]; }});
  await sync(env, key, null, factory);
  await sync(env, key, null, factory);
  const old = await DB.prepare('SELECT payload FROM months WHERE month = ?').bind(month).first();
  assert.ok(!new TextDecoder().decode(old.payload).includes('Mercadona'));
  const records = await unseal(key, `month:${month}`, old.payload);
  assert.equal(records.length, 1);
  const failed = async () => ({check: async () => {}, pages: async function* () { yield [row(date, {entry_reference: 'b'})]; throw new Error('partial'); }});
  await assert.rejects(sync(env, key, null, failed), /previous report/);
  const current = await DB.prepare('SELECT payload FROM months WHERE month = ?').bind(month).first();
  assert.deepEqual(current.payload, old.payload);
  const signedInToken = token();
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires) VALUES (?, ?, ?)')
    .bind(hash(signedInToken).toString('hex'), token(), Date.now() + 60_000).run();
  const headers = {cookie: `${sessionName}=${signedInToken}`};
  const response = await Worker.fetch(new Request(`${origin}/api/month?month=${month}`, {headers}), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), [[date, -2649, '', 'Mercadona']]);
  const changed = await Worker.fetch(new Request(`${origin}/api/month?month=${month}&revision=old`, {headers}), env);
  assert.equal(changed.status, 409);
});

test('Excel stores formula-like descriptions as literal text', async () => {
  const description = '=HYPERLINK("https://example.test") & <bank>';
  const parts = workbook([['2026-12', [['2026-12-01', -100, 'Merchant', description]]]], DEFAULT_RULES, '2026-12-01T00:00:00Z');
  const raw = Buffer.from(await new Blob(parts).arrayBuffer());
  assert.equal(raw.readUInt32LE(0), 0x04034b50);
  const text = raw.toString('utf8');
  assert.match(text, /t="inlineStr"><x:is><x:t xml:space="preserve">=HYPERLINK/);
  assert.match(text, /&amp; &lt;bank&gt;/);
  assert.doesNotMatch(text, /<x:f[ >]/);
});
