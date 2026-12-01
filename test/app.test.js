import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import Worker, {authorized} from '../worker/index.js';
import { lease, readVault, seal, unseal, vaultKey, writeVault } from '../worker/vault.js';
import { collect, madrid, sync } from '../worker/sync.js';
import { workbook } from '../public/excel.js';
import { DEFAULT_RULES, summarize } from '../public/spending.js';
import { banking } from '../worker/banking.js';

const origin = 'https://bank-expenses.test';
const identity = {access: {aud: 'audience', getIdentity: async () => ({email: 'owner@example.test'})}};

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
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
    ACCESS_AUDIENCE: 'audience', ACCESS_EMAIL: 'owner@example.test'};
  return {env, DB};
}

const row = (date, overrides = {}) => ({status: 'BOOK', booking_date: date, credit_debit_indicator: 'DBIT',
  transaction_amount: {currency: 'EUR', amount: '26.49'}, remittance_information: ['Mercadona'], ...overrides});

test('requires a verified owner identity, expected audience and exact hostname', async () => {
  const {env} = fixture();
  const req = new Request(`${origin}/api/status`, {headers: {'cf-access-authenticated-user-email': 'owner@example.test'}});
  assert.equal((await Worker.fetch(req, env, {})).status, 403);
  assert.equal(await authorized(req, env, identity), true);
  const page = await Worker.fetch(new Request(origin), env, identity);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Spending by category/);
  assert.equal((await Worker.fetch(new Request(`${origin}/app.js`), env, {})).status, 403);
  assert.equal(await authorized(req, env, {access: {...identity.access, aud: 'wrong'}}), false);
  assert.equal(await authorized(new Request('https://other.example.test/'), env, identity), false);
  assert.equal((await Worker.fetch(new Request(`${origin}/api/nightly`, {method: 'POST', headers: {origin: 'https://other.test'}, body: '{}'}), env, identity)).status, 403);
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
  const stub = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.enablebanking.com');
    assert.equal(url.pathname, '/application');
    assert.equal(init.redirect, 'error');
    return Response.json({environment: 'PRODUCTION', active: true, services: ['AIS', 'PIS'],
      redirect_urls: [`${origin}/auth/callback`]});
  });
  const client = await banking(env);
  await assert.rejects(client.check(), /AIS/);
  assert.equal(stub.mock.callCount(), 1);
});

test('retries deduplicate references while preserving identical unreferenced purchases', () => {
  const date = '2026-12-01';
  const ref = row(date, {entry_reference: 'stable'});
  const records = collect([row(date), row(date), ref, ref, row(date, {status: 'PDNG'})], date, date);
  assert.deepEqual(summarize([...records.values()], DEFAULT_RULES).totals, [['Groceries', 7947]]);
  assert.throws(() => collect([ref, {...ref, remittance_information: ['Cafe']}], date, date));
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
  const response = await Worker.fetch(new Request(`${origin}/api/month?month=${month}`), env, identity);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), [[date, -2649, '', 'Mercadona']]);
  const changed = await Worker.fetch(new Request(`${origin}/api/month?month=${month}&revision=old`), env, identity);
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
