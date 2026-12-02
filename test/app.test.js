import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import Worker from '../worker/index.js';
import { lease, readVault, seal, unseal, vaultKey, writeVault } from '../worker/vault.js';
import { collect, madrid, sync } from '../worker/sync.js';
import { workbook } from '../public/excel.js';
import { CUSTOM_RULES_VERSION, customRules, DEFAULT_RULES, reportRules, RULES_VERSION, spendingGroups, summarize } from '../public/spending.js';
import { lastTwelveMonths, summarizeTrend } from '../public/trend.js';
import { transferEvidence } from '../worker/transfers.js';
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
  assert.ok(reportRules({version: RULES_VERSION, rules: []}).length === 0);
});

test('spending catalog recognizes Catalan descriptions across all default categories', () => {
  const examples = [
    ['Pagament via PayPal', 'PayPal'],
    ['Bizum enviat', 'Bizum'],
    ['Impost sobre vehicles', 'Taxes'],
    ['Taverna del barri', 'Bars'],
    ['Subscripció de plats preparats', 'Meal subscriptions'],
    ['Botiga d’alimentació del barri', 'Groceries'],
    ['Menjar per emportar', 'Takeaway & delivery'],
    ['Menú del dia', 'Dining & cafés'],
    ['Recàrrega de vehicle elèctric', 'EV charging'],
    ['Benzina 95', 'Fuel'],
    ['Aparcament zona blava', 'Parking & tolls'],
    ['Canvi de pneumàtics', 'Vehicle maintenance'],
    ['Bitllet d’autobús', 'Public transport'],
    ['Servei de VTC', 'Taxi & rideshare'],
    ['Quota de música en línia', 'Streaming & music'],
    ['OPENAI *CHATGPT SUBSCR', 'Software & cloud'],
    ['Xbox Game Pass', 'Gaming subscriptions'],
    ['Quota del gimnàs', 'Gym memberships'],
    ['Factura de telefonia mòbil i fibra òptica', 'Phone & internet'],
    ['Farmàcies del barri', 'Pharmacy'],
    ['Lloguer del pis, novembre', 'Rent'],
    ['Consum d’electricitat', 'Electricity & gas'],
    ['Consum d’aigua de novembre', 'Water'],
    ['Forn de pa', 'Bakeries'],
    ['Òptica Universitària', 'Opticians'],
    ['Comanda Amazon', 'Amazon'],
    ['Botiga de roba i calçat', 'Clothing & footwear'],
    ['Botiga d’informàtica', 'Electronics & appliances'],
    ['Bricolatge a la llar', 'Home & DIY'],
    ['Llibreria i papereria', 'Books & stationery'],
    ['Botiga d’esports', 'Sports & outdoors'],
    ['Perfumeria i cosmètica', 'Beauty & personal care'],
    ['Botiga de mascotes', 'Pet supplies'],
    ['Jocs de taula', 'Toys & games'],
    ['Grans magatzems', 'Department stores'],
    ['Reserva d’hotel', 'Stays & accommodation'],
  ];
  assert.deepEqual(new Set(examples.map(([, category]) => category)), new Set(DEFAULT_RULES.map(rule => rule.category)));
  const result = summarize(examples.map(([label]) => ['2026-11-18', -100, '', label]), DEFAULT_RULES);
  for (const [index, [label, expected]] of examples.entries()) assert.equal(result.transactions[index].category, expected, label);
});

test('merchant aliases distinguish overlapping Catalan labels, rentals and Amazon descriptors', () => {
  const examples = [
    ['CONSUM', '', 'Groceries'], ['', 'COMPRA TARGETA CONSUM 0356', 'Groceries'],
    ['Ametller Origen', '', 'Groceries'], ['Caprabo', '', 'Groceries'], ['Condis', '', 'Groceries'],
    ['Plusfresc', '', 'Groceries'], ['Bon Àrea', '', 'Groceries'], ['Sorli', '', 'Groceries'],
    ['Benzinera', '', 'Fuel'], ['Petrolis', '', 'Fuel'], ['PETROLIS INDEPENDENTS', '', 'Fuel'], ['PETRO7', '', 'Fuel'],
    ['EsclatOil', '', 'Fuel'], ['BonpreuEsclat Mobilitat', '', 'Fuel'],
    ['E.S. ESCLAT', '', 'Fuel'], ['Compra tarjeta E.S. Sant Jordi', '', 'Fuel'],
    ['Operació amb targeta', 'Barcelona ES | Pagament amb targeta E. S. La Ronda', 'Fuel'],
    ['Comercio local', 'COMPRA TARJETA ES', 'Needs review'], ['E-S Digital', 'Barcelona ES', 'Needs review'],
    ['BonpreuEsclat Energia', '', 'Electricity & gas'], ['Bonpreu Esclat', '', 'Groceries'],
    ['Mobilitat', '', 'Public transport'], ['T-MOBILITAT', 'Metro', 'Public transport'], ['Rodalies', '', 'Public transport'],
    ['Mobilitat taxi', '', 'Taxi & rideshare'], ['AMZ*PRIME', '', 'Amazon'], ['Amazon.es', '', 'Amazon'],
    ['AMZN Mktp ES', '', 'Amazon'], ['AMAZONMKTPLACE PMTS', '', 'Amazon'],
    ['Amazon Pay', '', 'Needs review'], ['Amazonia', '', 'Needs review'],
    ['', 'Alquiler noviembre', 'Rent'], ['', 'Arrendament de l’habitatge', 'Rent'],
    ['', 'Lloguer d’una furgoneta', 'Needs review'], ['', 'Alquiler de coche', 'Needs review'],
    ['Turris', '', 'Bakeries'], ['Desigual', '', 'Clothing & footwear'], ['Cottet', '', 'Opticians'],
    ['FesMés', '', 'Home & DIY'], ['Abacus', '', 'Books & stationery'], ['Wala', '', 'Sports & outdoors'],
    ['Druni', '', 'Beauty & personal care'], ['Kiwoko', '', 'Pet supplies'], ['Media Markt', '', 'Electronics & appliances'],
  ];
  const result = summarize(examples.map(([party, note]) => ['2026-11-18', -100, party, note]), DEFAULT_RULES);
  for (const [index, [party, note, expected]] of examples.entries())
    assert.equal(result.transactions[index].category, expected, [party, note].filter(Boolean).join(' — '));
  assert.deepEqual(result.transactions.find(row => row.party === 'AMZ*PRIME').tags, ['Online shopping', 'Subscription']);
  const moved = summarize([
    ['2026-11-18', -100, '', 'Traspàs entre comptes propis'],
    ['2026-11-18', -200, '', 'Traspàs al compte d’estalvi'],
    ['2026-11-18', -300, '', 'Transferència emesa a un proveïdor'],
  ], DEFAULT_RULES);
  assert.equal(moved.internalTotal, 300);
  assert.equal(moved.possibleTotal, 300);
  assert.equal(transferEvidence({bank_transaction_code: {description: 'Transferència emesa'}}, true)?.transfer, true);
});

test('known subscription products share a tag while keeping their spending categories', () => {
  const examples = [
    ['OPENAI *CHATGPT SUBSCR', 'Software & cloud'], ['ChatGPT Plus', 'Software & cloud'],
    ['Subscripció ChatGPT Pro', 'Software & cloud'],
    ['MSFT * MICROSOFT 365', 'Software & cloud'], ['GOOGLE *GOOGLE ONE', 'Software & cloud'],
    ['Apple iCloud+', 'Software & cloud'], ['ADOBE CREATIVE CLOUD', 'Software & cloud'],
    ['GitHub Copilot Pro+', 'Software & cloud'], ['YouTube Premium', 'Streaming & music'],
    ['NINTENDO SWITCH ONLINE', 'Gaming subscriptions'], ['Cuota de gimnasio', 'Gym memberships'],
    ['Wetaca', 'Meal subscriptions'], ['AMZ*PRIME', 'Amazon'], ['Spotify', 'Streaming & music'],
  ];
  const others = [
    ['OPENAI *API', 'Needs review'], ['OPENAI', 'Needs review'], ['APPLE.COM/BILL', 'Needs review'],
    ['MICROSOFT STORE', 'Needs review'], ['Google Play', 'Needs review'], ['AMZN Mktp ES', 'Amazon'],
    ['PAYPAL *CHATGPT SUBSCR', 'PayPal'], ['Hotel con gimnasio', 'Needs review'],
    ['Consulta ChatGPT Plusvalía', 'Needs review'],
  ];
  const date = '2026-11-18';
  const report = summarize([...examples, ...others].map(([label]) => [date, -100, '', label]));
  for (const [index, [label, expected]] of [...examples, ...others].entries()) {
    const row = report.transactions[index];
    assert.equal(row.category, expected, label);
    assert.equal(row.tags.includes('Subscription'), index < examples.length, label);
  }
  assert.equal(spendingGroups(report.transactions, 'Subscription').reduce((total, group) => total + group.cents, 0),
    examples.length * 100);
  const override = {group: 'Personal', category: 'Work expenses', contains: ['chatgpt subscr']};
  assert.equal(summarize([[date, -100, 'OPENAI *CHATGPT SUBSCR', '']], [override]).transactions[0].category, 'Work expenses');
});

test('taxes, bars, PayPal and Bizum stay distinct without inflating spending with incoming or internal transfers', () => {
  const date = '2026-11-18';
  const report = summarize([
    [date, -500, 'Bar Restaurant La Plaça', ''],
    [date, -200, 'BARCELONA card payment', ''],
    [date, -600, 'Restaurante La Hacienda', ''],
    [date, -10000, 'AEAT', 'IRPF arrendament del pis'],
    [date, 1500, 'Agència Tributària de Catalunya', 'Devolució'],
    [date, -2000, 'PAYPAL *DESIGUAL', ''],
    [date, 800, '', 'Abonament PayPal'],
    [date, -3000, '', 'Bizum enviat'],
    [date, 500, '', 'Bizum rebut'],
    [date, -1000, '', 'Bizum', {decision: true}],
  ], DEFAULT_RULES);
  assert.deepEqual(report.transactions.map(row => [row.category, row.kind]), [
    ['Bars', 'spending'], ['Needs review', 'spending'], ['Dining & cafés', 'spending'],
    ['Taxes', 'spending'], ['Taxes', 'credit'], ['PayPal', 'spending'], ['PayPal', 'credit'],
    ['Bizum', 'spending'], ['Bizum', 'credit'], ['Internal transfer', 'internal'],
  ]);
  assert.equal(report.total, 16300);
  assert.deepEqual(report.groups.find(group => group.name === 'Payment services')?.categories,
    [{name: 'Bizum', cents: 3000}, {name: 'PayPal', cents: 2000}]);
});

test('monthly trend follows Madrid months and separates missing history from zero spending', () => {
  const months = lastTwelveMonths(new Date('2026-11-30T23:15:00Z'));
  assert.equal(months.length, 12);
  assert.equal(months[0], '2026-01');
  assert.equal(months.at(-1), '2026-12');
  const reports = new Map([
    ['2026-11', summarize([
      ['2026-11-18', -5000, '', 'Traspàs entre comptes propis'],
      ['2026-11-18', -2000, 'Wetaca', ''],
      ['2026-11-18', -3000, '', 'Benzina'],
    ], DEFAULT_RULES)],
    ['2026-12', summarize([['2026-12-01', 900, '', 'Bizum rebut']], DEFAULT_RULES)],
  ]);
  const trend = summarizeTrend(months, reports);
  assert.equal(trend.points[0].groups, null);
  assert.equal(trend.points.at(-2).cash, 5000);
  assert.equal(trend.points.at(-2).groups.map(group => group.cents).reduce((sum, cents) => sum + cents), 5000);
  assert.deepEqual(trend.points.at(-1).groups, []);
  assert.deepEqual(trend.legend, ['Transport', 'Food & drink']);
});

test('saved category rules gain new defaults while keeping merchant and tag customizations', () => {
  const oldFuel = {group: 'Transport', category: 'Fuel', tags: ['Car'], contains: [
    'gasolinera', 'gasolina', 'gasóleo', 'estación de servicio', 'repsol', 'petronor', 'cepsa', 'moeve', 'plenoil',
    'ballenoil', 'galp', 'my station',
  ]};
  const custom = {group: 'Personal', category: 'Local café', contains: ['Bar personal']};
  const upgraded = reportRules({rules: [custom, oldFuel]});
  assert.deepEqual(upgraded[0], custom);
  assert.deepEqual(upgraded[1].tags, ['Car']);
  assert.ok(upgraded[1].contains.includes('my station'));
  assert.ok(upgraded[1].contains.includes('benzina'));
  assert.ok(upgraded.some(rule => rule.category === 'Rent'));
  assert.ok(upgraded.some(rule => rule.category === 'Amazon'));
  const secondVersion = reportRules({version: 2, rules: [custom]});
  assert.deepEqual(secondVersion.map(rule => rule.category), ['Local café', 'PayPal', 'Bizum', 'Taxes', 'Bars']);
  const secondVersionFuel = reportRules({version: 2, rules: [oldFuel]})[0];
  assert.ok(secondVersionFuel.contains.includes('petrolis'));
  assert.ok(secondVersionFuel.contains.includes('my station'));
  assert.deepEqual(reportRules({version: RULES_VERSION, rules: [custom]}), [custom]);
  assert.ok(reportRules(null).every(rule => rule.contains.length <= 30));
});

test('the catalogue covers additional merchant terms and the editor keeps only personal matches', () => {
  const knownGroceries = DEFAULT_RULES.find(rule => rule.category === 'Groceries');
  assert.ok(knownGroceries.contains.length > 30);
  const custom = {group: 'Personal', category: 'My shopping', contains: ['amazon']};
  const saved = {version: RULES_VERSION, rules: [custom, ...reportRules(null)]};
  assert.deepEqual(customRules(saved), [custom]);
  assert.deepEqual(customRules(null), []);
  const labels = ['Keisy', 'SPAR', 'Amazon', 'PETROLIS'];
  const result = summarize(labels.map(label => ['2026-11-18', -100, label, '']), customRules(saved));
  assert.deepEqual(result.transactions.map(item => item.category), ['Groceries', 'Groceries', 'My shopping', 'Fuel']);
  const deliberatePreset = {...knownGroceries, contains: ['mercadona']};
  assert.deepEqual(customRules({version: CUSTOM_RULES_VERSION, rules: [deliberatePreset]}), [deliberatePreset]);
  const previousStreaming = {group: 'Entertainment', category: 'Streaming & music', tags: ['Subscription'], contains: [
    'spotify', 'netflix', 'disney plus', 'filmin', 'hbo max', 'reproducció en continu', 'música en línia',
    'subscripció de música', 'videoclub en línia',
  ]};
  assert.deepEqual(customRules({version: RULES_VERSION, rules: [custom, previousStreaming]}), [custom]);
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
  const customRule = {group: 'Food & drink', category: 'Groceries', tags: [], contains: ['botiga local']};
  assert.equal((await post('/api/rules', [customRule])).status, 200);
  const status = await Worker.fetch(new Request(`${origin}/api/status`, {headers: {cookie}}), env);
  assert.deepEqual((await status.json()).rules, [customRule]);
  const getCustomRules = async () => (await (await Worker.fetch(
    new Request(`${origin}/api/status?rules=custom`, {headers: {cookie}}), env,
  )).json()).rules;
  await writeVault(DB, key, 'rules', {version: RULES_VERSION, rules: [customRule, ...reportRules(null)]});
  assert.deepEqual(await getCustomRules(), [customRule]);
  assert.equal((await post('/api/rules?rules=custom', [])).status, 200);
  assert.deepEqual(await getCustomRules(), []);
  assert.equal(summarize([[date, -100, 'PETROLIS', '']], await getCustomRules()).transactions[0].category, 'Fuel');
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
