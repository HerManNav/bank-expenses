import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign, verify, X509Certificate } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { decodeWords } from 'postal-mime';
import Worker from '../worker/index.js';
import { lease, readVault, seal, unseal, vaultKey, writeVault } from '../worker/vault.js';
import { collect, importWindow, madrid, sync } from '../worker/sync.js';
import { workbook } from '../public/excel.js';
import { DEFAULT_RULES, spendingSegments, summarize } from '../public/spending.js';
import { directoryData } from '../public/merchant-directory-data.js';
import { findMerchantCategory } from '../public/merchant-directory.js';
import { lastTwelveMonths, summarizeTrend, trendScale } from '../public/trend.js';
import { reportRows, transferEvidence } from '../worker/transfers.js';
import { checkTransferConcepts, importTransferConcepts } from '../worker/transfer-concepts.js';
import { banking } from '../worker/banking.js';
import { listWorkspaces, workspace } from '../worker/workspace.js';
import { assignBankAccounts, bankAssignments } from '../worker/bank-connect.js';
import { parseReceiptMail } from '../public/receipt-content.js';
import { matchEmailReceipts } from '../worker/receipt-matches.js';
import { paypalWalletReceipts } from '../worker/paypal.js';
import { gmailScope, importGmailHistory } from '../public/gmail-history.js';

const origin = 'https://bank-expenses.test';
const hash = value => createHash('sha256').update(value).digest();
const token = () => crypto.getRandomValues(new Uint8Array(32)).toBase64({alphabet: 'base64url', omitPadding: true});
const sessionName = '__Host-bankexpenses-session';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  for (const migration of ['0001_init.sql', '0002_owner_auth.sql', '0003_shared_workspaces.sql', '0004_account_workspaces.sql'])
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

test('forwarded receipt formats extract only purchase fields and leave ambiguous payments unlinked', () => {
  const mail = {from: 'PayPal <service@intl.paypal.com>', subject: 'Recibo de su pago', date: '2026-09-24',
    html: '<p>Pago a: Google</p><p>Id. de transacción: Z3ABC9281P101882C</p><p>Importe total: 29,99 EUR</p>' +
      '<table><tr><th>Descripción</th><th>Precio unitario</th><th>Cantidad</th><th>Importe</th></tr>' +
      '<tr><td>YouTube Premium</td><td>29,99 €</td><td>1</td><td>29,99 €</td></tr></table>'};
  const now = Date.parse('2026-10-01');
  const receipt = parseReceiptMail(mail, now);
  assert.deepEqual(receipt, {source: 'PayPal', merchant: 'Google', date: '2026-09-24', cents: 2999,
    reference: 'Z3ABC9281P101882C', item: 'YouTube Premium'});
  assert.equal(parseReceiptMail({...mail, subject: 'Reembolso del pago'}, now), null);
  assert.equal(parseReceiptMail({...mail, html: mail.html.replace('EUR', 'USD')}, now), null);
  const spainMail = {...mail, from: 'servicio@paypal.es', subject: 'Recibo de su pago a Google',
    text: 'Ha pagado 29,99 € EUR a Google\nVendedor\nGoogle\nFecha de la transacción\n24 sept 2026\nId. de pedido\nGPA.3333-1234-5678-98765\nDescripción: YouTube Premium'};
  assert.deepEqual(parseReceiptMail(spainMail, now), {...receipt, reference: 'GPA.3333-1234-5678-98765'});
  assert.equal(parseReceiptMail({...spainMail, subject: 'Autorización de pago'}, now), null);
  const otherwiseEligible = ['2026-09-24', -2999, 'Google Payment Ireland Ltd.', 'General Payment'];
  const archive = [['entry-a', otherwiseEligible], ['entry-b', otherwiseEligible]];
  assert.equal(matchEmailReceipts(archive, [receipt], true).size, 0);
  assert.equal(matchEmailReceipts(archive.slice(0, 1), [receipt], false).size, 0);
  assert.equal(matchEmailReceipts(archive.slice(0, 1), [receipt], true).get('entry-a').description, 'YouTube Premium');
  const exact = [[`ref:${receipt.reference}`, ['2026-09-30', -2999, 'Google', '']]];
  assert.equal(matchEmailReceipts(exact, [receipt], false).size, 1);
  const conflicting = [{...receipt, item: 'Other matching purchase', reference: 'OTHER1871261425'}, receipt];
  assert.equal(matchEmailReceipts(archive.slice(0, 1), conflicting, true).size, 0);
  const nextDay = [['entry-c', ['2026-09-25', -2999, 'Google', 'General Payment']]];
  assert.equal(matchEmailReceipts(nextDay, [receipt], true).get('entry-c').description, 'YouTube Premium');
  assert.equal(matchEmailReceipts([...nextDay, ['entry-d', nextDay[0][1]]], [receipt], true).size, 0);
  assert.equal(matchEmailReceipts([...archive, ...nextDay], [receipt], true).size, 0);
});

test('compact PayPal receipts retain one item name across Spanish, Catalan and English layouts', () => {
  const mail = {from: 'PayPal <servicio@paypal.es>', subject: 'Recibo de su pago a Google', date: '2026-09-24',
    text: 'Ha pagado 10,99 € EUR a Google\nVendedor\nGoogle\nId. de transacción\nA1122334455667788'};
  const now = Date.parse('2026-10-01');
  const spanish = 'Ver detalles del pago\nYouTube Premium\nCant.: 1\n10,99 €\nSubtotal\n10,99 €';
  assert.equal(parseReceiptMail({...mail, text: `${mail.text}\n${spanish}`}, now).item, 'YouTube Premium');
  const html = '<div>Ver detalles del pago</div><table><tr><td>100 GB (<br>Google<br>One)<br>' +
    'Cant.: 1</td><td>10,99 &euro;</td></tr></table><div>Subtotal</div><div>10,99 &euro;</div>';
  assert.equal(parseReceiptMail({...mail, html}, now).item, '100 GB (Google One)');
  const variants = [
    ['View payment details\nVideo game code Qty: 1 10.99 EUR\nTotal: 10.99 EUR', 'Video game code'],
    ['Veure els detalls del pagament\nServei digital\nQuantitat: 1\n10,99 €\nTotal\n10,99 €', 'Servei digital'],
    ['Ver detalles del pago\nFirst item\nCant.: 1\n5,99 €\nSecond item\nCant.: 1\n5,00 €\nSubtotal\n10,99 €', ''],
    ['Ver detalles del pago\nYouTube Premium\nCant.: 1\nSubtotal\n10,99 €', ''],
    ['Unrelated item\nCant.: 1\n10,99 €\nSubtotal\n10,99 €', ''],
  ];
  for (const [body, item] of variants) assert.equal(parseReceiptMail({...mail, text: `${mail.text}\n${body}`}, now).item, item);
});

test('uses a receipt’s localized purchase date and merchant-scoped invoice to resolve delayed email', () => {
  const mail = {from: 'PayPal <servicio@paypal.es>', subject: 'Recibo de su pago a seller', date: '2026-10-04',
    text: 'Pago a: Taller del Río\nId. de transacción: TRANSACTION629003\nNúmero de factura: INV-20260929\n' +
      'Fecha de la transacción: 29 de septiembre de 2026\nTotal: 18,50 EUR\nDescripción: Revisión bicicleta'};
  const now = Date.parse('2026-10-05');
  const receipt = parseReceiptMail(mail, now);
  assert.equal(receipt.purchaseDate, '2026-09-29');
  assert.equal(receipt.invoiceReference, 'INV-20260929');
  for (const date of ['29 set. 2026', 'September 29, 2026', '2026-09-29T23:59:00+02:00']) {
    assert.equal(parseReceiptMail({...mail, text: mail.text.replace('29 de septiembre de 2026', date)}, now).purchaseDate, '2026-09-29');
  }
  for (const date of ['31 sept 2026', '2 October 2025', '12/09/2026']) {
    assert.equal(parseReceiptMail({...mail, text: mail.text.replace('29 de septiembre de 2026', date)}, now).purchaseDate, undefined);
  }
  for (const subject of ['Payment authorization', 'Autorización de pago', 'Invoice reminder', 'Pagament pendent', 'Pago recibido', 'Refund']) {
    assert.equal(parseReceiptMail({...mail, subject}, now), null);
  }
  assert.equal(parseReceiptMail({...mail, text: mail.text.replace('18,50 EUR', '18.50 USD')}, now), null);

  const wallet = (date, merchant, amount = -1850, note = '') => [date, amount, merchant, note];
  const onDate = ['same-day', wallet('2026-09-29', 'PAYPAL *TALLER DEL RIO S.L.')];
  assert.equal(matchEmailReceipts([onDate], [receipt], true).get('same-day').description, 'Revisión bicicleta');
  const datedWrong = ['received-later', wallet('2026-10-04', 'Taller del Río')];
  assert.equal(matchEmailReceipts([onDate, datedWrong], [receipt], true).has('received-later'), false);
  const invoice = ['delayed', wallet('2026-10-02', 'Opaque label', -1850, 'Comercio: Taller del Río | Invoice number: INV-20260929')];
  assert.equal(matchEmailReceipts([onDate, invoice], [receipt], true).has('delayed'), true);
  assert.equal(matchEmailReceipts([invoice], [{...receipt, exactOnly: true}], true).size, 0);
  assert.equal(matchEmailReceipts([invoice], [receipt], false).size, 0);
  const conflicting = ['other', wallet('2026-10-02', 'Furniture Store', -1850, 'Invoice number: INV-20260929')];
  assert.equal(matchEmailReceipts([conflicting], [receipt], true).size, 0);
  assert.equal(matchEmailReceipts([['wrong-amount', wallet('2026-09-29', 'Taller del Río', -1800)]], [receipt], true).size, 0);
  assert.equal(matchEmailReceipts([['income', wallet('2026-09-29', 'Taller del Río', 1850)]], [receipt], true).size, 0);
  assert.equal(matchEmailReceipts([['ref:TRANSACTION629003', wallet('2026-09-29', 'Taller del Río', -1850,
    'Transferencia entre mis cuentas propias')]], [receipt], true).size, 0);
});

test('distinguishes captures behind a single order and leaves an order-only match ambiguous', () => {
  const base = {source: 'PayPal', merchant: 'Retailer', cents: 1099, date: '2026-09-24', orderReference: 'ORDER1112345'};
  const receipts = [{...base, reference: 'CAPTURE100001', item: 'First item'}, {...base, reference: 'CAPTURE200001', item: 'Second item'}];
  const row = value => [base.date, -base.cents, 'Retailer', value];
  assert.equal(matchEmailReceipts([['one', row('Order ID: ORDER1112345')]], receipts, true).size, 0);
  const exact = matchEmailReceipts([['a', row('Order ID: ORDER1112345 | Transaction ID: CAPTURE100001')],
    ['b', row('Order ID: ORDER1112345 | Transaction ID: CAPTURE200001')]], receipts, true);
  assert.equal(exact.get('a').description, 'First item');
  assert.equal(exact.get('b').description, 'Second item');
});

test('Gmail history searches pages once and saves only matching PayPal purchase fields', async () => {
  assert.equal(gmailScope, 'https://www.googleapis.com/auth/gmail.readonly');
  const now = Date.parse('2026-10-01');
  const body = 'Ha pagado 29,99 € EUR a Google\nVendedor: Google\nId. de pedido: GPA.3333-1234-5678-98765\n' +
    'Id. de transacción: A1122334455667788\nVer detalles del pago\nYouTube Premium\nCant.: 1\n29,99 €\nSubtotal\n29,99 €\n' +
    'Private content unrelated to the purchase.';
  const part = text => ({mimeType: 'text/plain', body: {data: Buffer.from(text).toString('base64url')}});
  const message = (from, subject, verified) => ({internalDate: String(Date.parse('2026-09-24T11:00:00Z')), payload: {
    mimeType: 'multipart/mixed', headers: [{name: 'From', value: from}, {name: 'Subject', value: subject},
      {name: 'Authentication-Results', value: `mx.google.com; dmarc=${verified ? 'pass' : 'fail'} header.from=paypal.es`}],
    parts: [{...part('Wrong item'), filename: 'attachment.txt'}, part(body)],
  }});
  const calls = [];
  const saved = [];
  const fetcher = async (url, options) => {
    assert.equal(url.origin, 'https://gmail.googleapis.com');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    const id = url.pathname.split('/').at(-1);
    calls.push(id);
    if (id === 'messages') {
      assert.match(url.searchParams.get('q'), new RegExp(`after:${Date.parse('2025-10-01') / 1000}`));
      assert.match(url.searchParams.get('q'), /from:servicio@paypal\.es/);
      assert.match(url.searchParams.get('q'), /subject:"Recibo de su pago"/);
      return Response.json(url.searchParams.get('pageToken') ? {messages: [{id: 'good'}, {id: 'unverified'}]} :
        {messages: [{id: 'good'}, {id: 'refund'}, {id: 'unrelated'}], nextPageToken: 'next'});
    }
    assert.equal(url.searchParams.get('format'), 'full');
    return Response.json(message(id === 'unrelated' ? 'other@example.test' : 'PayPal <servicio@paypal.es>',
      id === 'refund' ? 'Reembolso del pago' : '=?UTF-8?Q?Recibo_de_su_pago_a_Google?=', id !== 'unverified'));
  };
  const result = await importGmailHistory('synthetic-token', decodeWords, receipts => saved.push(...receipts), {now, fetcher});
  assert.deepEqual(calls, ['messages', 'good', 'refund', 'unrelated', 'messages', 'unverified']);
  assert.deepEqual(result, {matched: 2, oversized: 0});
  const receipt = {source: 'PayPal', merchant: 'Google', date: '2026-09-24', cents: 2999,
    reference: 'A1122334455667788', orderReference: 'GPA.3333-1234-5678-98765', item: 'YouTube Premium'};
  assert.deepEqual(saved, [receipt, {...receipt, exactOnly: true}]);
  const opaque = [['ref:wallet-no-shared-id', ['2026-09-24', -2999, 'Google', 'General Payment']]];
  assert.equal(matchEmailReceipts(opaque, [saved[1]], true).size, 0);
  assert.equal(matchEmailReceipts([[`ref:${receipt.reference}`, opaque[0][1]]], [saved[1]], true).size, 1);
  await assert.rejects(importGmailHistory('synthetic-token', decodeWords, assert.fail, {now,
    fetcher: async () => new Response(null, {status: 401})}), /Gmail access expired/);
});

test('Resend receipt webhook keeps aliases private and updates existing bank and wallet charges once', async t => {
  const {env, DB} = fixture();
  const webhookKey = new Uint8Array(32).fill(23);
  env.RESEND_API_KEY = 're_synthetic';
  env.RESEND_WEBHOOK_SECRET = `whsec_${webhookKey.toBase64()}`;
  env.RESEND_RECEIPT_DOMAIN = 'fixtures.resend.app';
  env.GMAIL_OAUTH_TEST_CLIENT_ID = '1234567890-synthetic.apps.googleusercontent.com';
  const ownerSession = token();
  const guestSession = token();
  const guest = crypto.randomUUID();
  const wallet = crypto.randomUUID();
  const day = new Date(Date.now() - 172_800_000).toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const revision = new Date().toISOString();
  await DB.prepare('INSERT INTO guest_auth VALUES (?, ?, ?, 0)').bind(guest, token(), 'synthetic').run();
  await DB.prepare('INSERT INTO guest_sync_state (id, last_sync) VALUES (?, ?)').bind(guest, revision).run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(revision).run();
  await DB.prepare('INSERT INTO account_workspaces (id, user_id, name, last_sync) VALUES (?, ?, ?, ?)')
    .bind(wallet, 'owner', 'Wallet', revision).run();
  for (const [user, cookie] of [['owner', ownerSession], [guest, guestSession]])
    await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires, user_id) VALUES (?, ?, ?, ?)')
      .bind(hash(cookie).toString('hex'), token(), Date.now() + 60_000, user).run();
  const request = (path, body, session = ownerSession) => Worker.fetch(new Request(origin + path, {
    method: body === undefined ? 'GET' : 'POST', headers: {cookie: session ? `${sessionName}=${session}` : '', origin},
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  const walletScope = `workspace:${wallet}`;
  const bankEntries = [['ref:ING902771823', [day, -2999, 'PayPal', 'PayPal debit']],
    ['ref:ORDERX129900', [day, -1780, 'Unknown processor', 'Card purchase']]];
  const olderDay = new Date(Date.now() - 3_888_000_000).toISOString().slice(0, 10);
  const olderMonth = olderDay.slice(0, 7);
  const olderEntries = [['ref:BANK119448523', [olderDay, -999, 'PayPal', 'PayPal debit', {paypalReferences: ['T701X619204551222']}]],
    ['ref:BANK119448524', [olderDay, -199, 'PayPal', 'PayPal debit']]];
  for (const [user, bank, entries] of [['owner', 'ING', bankEntries], [guest, 'Bank', bankEntries],
    [walletScope, 'PayPal', [['ref:wallet-opaque', [day, -2999, 'Google', 'General Payment']]]]]) {
    const key = await vaultKey(env, user);
    const prefix = user === 'owner' ? '' : user === guest ? `guest:${guest}:` : `${walletScope}:`;
    await writeVault(DB, key, `${prefix}connection`, {bank, uid: crypto.randomUUID()});
    await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(`${prefix}${month}`,
      await seal(key, `month:${prefix}${month}`, entries)).run();
    const older = user !== walletScope ? olderEntries : [['ref:wallet-opaque-older',
      [olderDay, -999, 'PayPal', 'General Payment | Id. de pedido: GPA.3333-1234-5678-98765']]];
    await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(`${prefix}${olderMonth}`,
      await seal(key, `month:${prefix}${olderMonth}`, older)).run();
  }
  assert.equal((await request('/api/receipt-inbox', undefined, null)).status, 403);
  assert.equal((await request('/mail-parser/postal-mime.js', undefined, null)).status, 403);
  assert.match((await request('/mail-parser/postal-mime.js')).headers.get('content-type'), /text\/javascript/);
  const {address} = await (await request('/api/receipt-inbox', {enabled: true})).json();
  const guestInbox = await (await request('/api/receipt-inbox', {enabled: true}, guestSession)).json();
  assert.match(address, /^receipts-[a-f0-9]{48}@fixtures\.resend\.app$/);
  assert.notEqual(address, guestInbox.address);
  assert.equal((await request(`/api/workspace/${wallet}/receipt-inbox`, undefined, guestSession)).status, 400);

  const providerId = crypto.randomUUID();
  let fetches = 0;
  let upstreamRedirect = false;
  let mail = {id: providerId, to: ['original@example.test'], received_for: [address], from: 'PayPal <servicio@paypal.es>',
    created_at: revision, headers: {date: `${day}T08:00:00Z`, 'Authentication-Results': 'dmarc=pass'},
    authentication: {dmarc: 'fail', dkim: 'pass', spf: 'fail'}, subject: 'Recibo de su pago a Google',
    text: 'Ha pagado 29,99 € EUR a Google\nVendedor\nGoogle\nId. de pedido\nGPA.3333-1234-5678-98765\nDescripción: YouTube Premium'};
  t.mock.method(globalThis, 'fetch', async request => {
    fetches++;
    assert.equal(request.url, `https://api.resend.com/emails/receiving/${providerId}?html_format=cid`);
    assert.equal(request.redirect, 'manual');
    return upstreamRedirect ? Response.redirect('https://other.example.test/', 302) : Response.json(mail);
  });
  const signedKey = await crypto.subtle.importKey('raw', webhookKey, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const receive = async ({expired = false, tampered = false} = {}) => {
    const id = 'msg_synthetic';
    const timestamp = String(Math.floor(Date.now() / 1000) - (expired ? 3600 : 0));
    const body = JSON.stringify({type: 'email.received', data: {email_id: providerId, to: mail.to}});
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', signedKey, new TextEncoder().encode(`${id}.${timestamp}.${body}`))).toBase64();
    return Worker.fetch(new Request(`${origin}/webhooks/resend-receipts`, {method: 'POST',
      headers: {'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${mac}`}, body: tampered ? body + ' ' : body}), env);
  };
  const report = async (prefix = '/api', session = ownerSession) => summarize(await (await request(`${prefix}/month?month=${month}`, undefined, session)).json());
  assert.equal((await receive({expired: true})).status, 401);
  assert.equal((await receive({tampered: true})).status, 401);
  assert.equal(fetches, 0);
  upstreamRedirect = true;
  const redirectResponse = await receive();
  assert.equal(redirectResponse.status, 503);
  assert.match(await redirectResponse.text(), /Resend receiving API returned HTTP 302/);
  assert.equal(fetches, 1);
  upstreamRedirect = false;
  assert.equal((await receive()).status, 204);
  assert.equal((await report()).needsReview.length, 2);
  assert.equal((await (await request('/api/receipt-inbox')).json()).lastReceipt, null);
  mail.authentication.dmarc = 'gray';
  assert.equal((await receive()).status, 204);
  assert.equal((await receive()).status, 204);
  assert.equal((await report()).transactions[0].party, 'YouTube Premium');
  assert.equal((await report(`/api/workspace/${wallet}`)).transactions[0].category, 'Streaming & music');
  assert.equal((await report()).needsReview.length, 1);
  assert.equal((await report('/api', guestSession)).needsReview.length, 2);
  assert.equal((await report()).transactions.length, 2);

  mail = {...mail, from: 'sales@store.example.test', subject: 'Order confirmation', text: '',
    html: `<script type="application/ld+json">${JSON.stringify({'@context': 'https://schema.org', '@type': 'Order',
      merchant: {name: 'Mercadona'}, orderNumber: 'ORDERX129900', orderDate: day, priceCurrency: 'EUR', price: '17.80',
      acceptedOffer: {itemOffered: {name: 'Weekly groceries'}}})}</script>`};
  assert.equal((await receive()).status, 204);
  assert.deepEqual((await report()).transactions.map(entry => entry.category), ['Streaming & music', 'Groceries']);
  assert.ok((await (await request('/api/receipt-inbox')).json()).lastReceipt);
  mail = {...mail, from: 'forwarding-noreply@google.com', subject: 'Gmail Forwarding Confirmation', text: 'Confirmation code: 128612849'};
  assert.equal((await receive()).status, 204);
  assert.equal((await (await request('/api/receipt-inbox')).json()).gmailCode, '128612849');
  await request('/api/receipt-inbox', {enabled: false});
  await receive();
  assert.equal((await (await request('/api/receipt-inbox')).json()).gmailCode, null);
  assert.deepEqual((await report()).transactions.map(entry => entry.category), ['Streaming & music', 'Groceries']);
  const oldReport = async (prefix = '/api', session = ownerSession) =>
    summarize(await (await request(`${prefix}/month?month=${olderMonth}`, undefined, session)).json());
  assert.equal((await oldReport()).needsReview.length, 2);
  const item = {source: 'PayPal', reference: 'T701X619204551222', orderReference: 'GPA.3333-1234-5678-98765',
    date: olderDay, cents: 999, merchant: 'Google', item: 'YouTube Premium'};
  assert.equal((await request('/api/gmail-history', {action: 'save', receipts: [item]}, null)).status, 403);
  assert.equal((await request('/api/gmail-history', {action: 'save', receipts: [item]}, guestSession)).status, 403);
  assert.equal((await request('/api/gmail-history', {action: 'save', receipts: [item, {...item, cents: 0}]})).status, 400);
  assert.equal((await oldReport()).needsReview.length, 2);
  const gmailUrl = '/api/gmail-history';
  assert.deepEqual((await (await request('/api/sync-targets')).json()).gmailHistory, {status: 'available'});
  assert.equal((await request('/gmail-connect.html', undefined, null)).status, 403);
  assert.equal((await request('/gmail-connect.html', undefined, guestSession)).status, 404);
  const dashboard = await request('/');
  assert.doesNotMatch(dashboard.headers.get('content-security-policy'), /google/);
  assert.match(dashboard.headers.get('content-security-policy'), /frame-src 'self'/);
  const connectionMenu = await dashboard.text();
  assert.match(connectionMenu, /id="gmail-import-info"[^>]*popovertarget="gmail-import-help"/);
  assert.match(connectionMenu, /id="gmail-import-help" popover>\s*<p>BankExpenses uses Gmail to match and categorize bank and wallet charges\./);
  const gmailPage = await request('/gmail-connect.html');
  assert.match(gmailPage.headers.get('content-security-policy'), /https:\/\/gmail\.googleapis\.com/);
  assert.match(gmailPage.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const embeddedGmail = await request('/gmail-connect.html?embedded=1');
  assert.match(embeddedGmail.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  const embeddedContent = await embeddedGmail.text();
  assert.match(embeddedContent, /data-gmail-embedded="true"/);
  assert.match(embeddedContent, /id="gmail-authorize"[^>]*>Import receipts from Gmail<\/button>/);
  assert.equal((await request('/gmail-connect.html?embedded=1', undefined, guestSession)).status, 404);
  assert.equal((await (await request(gmailUrl)).json()).clientId, env.GMAIL_OAUTH_TEST_CLIENT_ID);
  assert.deepEqual(await (await request(gmailUrl, {action: 'skip'})).json(), {status: 'skipped'});
  assert.deepEqual((await (await request('/api/sync-targets')).json()).gmailHistory, {status: 'skipped'});
  const previous = {status: 'complete', matched: 1, oversized: 0};
  await writeVault(DB, await vaultKey(env, 'owner'), 'gmail-receipt-history', previous);
  assert.deepEqual((await (await request('/api/sync-targets')).json()).gmailHistory, {status: 'available'});
  assert.deepEqual(await (await request(gmailUrl, {action: 'save', receipts: [{...item, item: ''}]})).json(), {imported: 1});
  assert.equal((await oldReport()).needsReview.length, 2);
  assert.deepEqual(await (await request(gmailUrl, {action: 'save', receipts: [item]})).json(), {imported: 1});
  assert.deepEqual(await (await request(gmailUrl, {action: 'save', receipts: [item]})).json(), {imported: 0});
  const state = {...previous, version: 3};
  assert.deepEqual(await (await request(gmailUrl, {action: 'complete', matched: 1, oversized: 0})).json(), state);
  assert.deepEqual(await (await request(gmailUrl, {action: 'skip'})).json(), state);
  assert.deepEqual((await (await request('/api/sync-targets')).json()).gmailHistory, state);
  assert.deepEqual(await (await request(gmailUrl, undefined, guestSession)).json(), {clientId: null, state: null});
  const refreshed = await oldReport();
  assert.equal(refreshed.needsReview.length, 1);
  assert.equal(refreshed.transactions.length, 2);
  assert.equal(refreshed.transactions[0].category, 'Streaming & music');
  const breakdown = await (await request(`/api/paypal-breakdown?month=${olderMonth}`)).json();
  assert.equal(breakdown.rows[0].method, 'reference');
  assert.equal((await oldReport(`/api/workspace/${wallet}`)).transactions[0].party, 'YouTube Premium');
  assert.equal((await oldReport('/api', guestSession)).needsReview.length, 2);

  const guestWallet = crypto.randomUUID();
  const guestScope = `workspace:${guestWallet}`;
  await DB.prepare('INSERT INTO account_workspaces (id, user_id, name) VALUES (?, ?, ?)').bind(guestWallet, guest, 'Wallet').run();
  await writeVault(DB, await vaultKey(env, guestScope), `${guestScope}:connection`, {bank: 'PayPal', uid: crypto.randomUUID()});
  env.GMAIL_OAUTH_CLIENT_ID = '1234567890-production.apps.googleusercontent.com';
  assert.equal((await (await request(gmailUrl, undefined, guestSession)).json()).clientId, env.GMAIL_OAUTH_CLIENT_ID);
  assert.deepEqual((await (await request('/api/sync-targets', undefined, guestSession)).json()).gmailHistory, {status: 'available'});
  const guestItem = {...item, item: 'Google One'};
  const secondCapture = {...guestItem, reference: 'T701X619204551223', item: 'Steam wallet'};
  assert.deepEqual(await (await request(gmailUrl, {action: 'save', receipts: [guestItem, secondCapture]}, guestSession)).json(), {imported: 2});
  assert.deepEqual(await (await request(gmailUrl, {action: 'save', receipts: [guestItem, secondCapture]}, guestSession)).json(), {imported: 0});
  assert.deepEqual(await (await request(gmailUrl, {action: 'complete', matched: 2, oversized: 0}, guestSession)).json(), {...state, matched: 2});
  assert.equal((await oldReport('/api', guestSession)).transactions[0].category, 'Cloud storage');
  assert.equal((await oldReport()).transactions[0].category, 'Streaming & music');
  assert.equal((await (await request(gmailUrl)).json()).state.matched, 1);
});

test('a bank-only account imports insurance receipts, preserves review decisions and rejects other-account ambiguities', async () => {
  const {env, DB} = fixture();
  env.GMAIL_OAUTH_CLIENT_ID = '1234567890-production.apps.googleusercontent.com';
  const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const bankEntry = ['debit-a', [day, -18647, '', 'Pago en LINEA DIRECTA ASEGURADORAMADRID ES']];
  const manualEntry = ['debit-b', [day, -8232, 'MAPFRE', '', {category: 'Rent'}]];
  const guest = crypto.randomUUID();
  const secondary = crypto.randomUUID();
  const revision = new Date().toISOString();
  await DB.prepare('INSERT INTO guest_auth VALUES (?, ?, ?, 0)').bind(guest, token(), 'synthetic').run();
  await DB.prepare('INSERT INTO guest_sync_state (id, last_sync) VALUES (?, ?)').bind(guest, revision).run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(revision).run();
  await DB.prepare('INSERT INTO account_workspaces (id, user_id, name) VALUES (?, ?, ?)').bind(secondary, guest, 'Other bank').run();
  const cookies = new Map();
  for (const [user, prefix] of [['owner', ''], [guest, `guest:${guest}:`]]) {
    const cookie = token();
    cookies.set(user, cookie);
    await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires, user_id) VALUES (?, ?, ?, ?)')
      .bind(hash(cookie).toString('hex'), token(), Date.now() + 60_000, user).run();
    const key = await vaultKey(env, user);
    await writeVault(DB, key, `${prefix}connection`, {bank: 'ING', uid: crypto.randomUUID()});
    await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(`${prefix}${month}`,
      await seal(key, `month:${prefix}${month}`, [bankEntry, manualEntry])).run();
  }
  const request = (path, body, user = guest) => Worker.fetch(new Request(origin + path, {
    method: body === undefined ? 'GET' : 'POST', headers: {cookie: `${sessionName}=${cookies.get(user)}`, origin},
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  const monthly = async (user, account = '/api') => summarize(await (await request(`${account}/month?month=${month}`, undefined, user)).json());
  const receipt = {source: 'Insurance', merchant: 'Línea Directa', reference: `INS-${'a'.repeat(64)}`, item: 'Vehicle insurance',
    cents: 18_647, date: day, estimatedDate: false};
  const house = {...receipt, merchant: 'MAPFRE', reference: `INS-${'b'.repeat(64)}`, item: 'Home insurance', cents: 8232};
  assert.equal((await request('/api/gmail-history', undefined)).status, 200);
  assert.deepEqual((await (await request('/api/sync-targets')).json()).gmailHistory, {status: 'available'});
  const upload = (receipts) => request('/api/gmail-history', {action: 'save', receipts});
  assert.equal((await upload([{...receipt, item: 'Rent'}, house])).status, 400);
  assert.deepEqual(await (await upload([{...receipt, body: 'raw body', policyNumber: 'private'}, house])).json(), {imported: 2});
  assert.deepEqual(await (await upload([receipt, house])).json(), {imported: 0});
  const receipts = await readVault(DB, await vaultKey(env, guest), `guest:${guest}:purchase-receipts:${month}`);
  assert.deepEqual(receipts, [{...receipt, imported: true}, {...house, imported: true}]);
  const reported = await monthly(guest);
  assert.deepEqual(reported.transactions.map(row => row.category), ['Vehicle insurance', 'Rent']);
  assert.equal(reported.categorizedTotal, 26_879);
  assert.equal(reported.transactions[0].description, bankEntry[1][3]);
  assert.deepEqual((await monthly('owner')).transactions.map(row => row.category), ['Insurance', 'Rent']);

  const otherScope = `workspace:${secondary}`;
  const secondaryKey = await vaultKey(env, otherScope);
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(`${otherScope}:${month}`,
    await seal(secondaryKey, `month:${otherScope}:${month}`, [bankEntry])).run();
  assert.equal((await monthly(guest)).transactions[0].category, 'Insurance');
  assert.equal((await monthly(guest, `/api/workspace/${secondary}`)).transactions[0].category, 'Insurance');
});

test('PayPal categorization uses known merchants and keeps evidence across sources', () => {
  const day = '2026-06-30';
  const payment = evidence => [day, -1234, 'PayPal', 'PAYPAL Payment', evidence];
  const purchases = summarize([
    payment({paypal: {merchant: 'Crazy Factory GmbH', description: 'General Payment'}}),
    payment({paypal: {merchant: 'Izentit', description: 'General Payment'}}),
    payment({receipt: {source: 'PayPal', merchant: 'Google', description: ''},
      paypal: {merchant: 'Google Payment Ireland Limited', description: 'YouTube Music Premium'}}),
    payment({paypal: {merchant: 'Google Payment Ireland Limited', description: 'General Payment'}}),
    payment({receipt: {source: 'PayPal', merchant: 'Google', description: 'YouTube Premium'}, category: 'Pharmacy'}),
  ]);
  assert.deepEqual(purchases.transactions.map(row => row.category),
    ['General merchandise', 'Vehicle maintenance', 'Streaming & music', 'Needs review', 'Pharmacy']);
  assert.equal(purchases.transactions[2].party, 'YouTube Music Premium');
  assert.equal(purchases.needsReview.length, 1);
  assert.equal(purchases.total, 6170);
});

test('categorizes known PayPal game vendors across bank statements, wallet activity and receipts', () => {
  const date = '2026-06-30';
  const purchases = summarize([
    [date, -675, 'PAYPAL *STEAM', 'Pago por PayPal'],
    [date, -675, 'PayPal', 'Càrrec | VALVECORP'],
    [date, -675, 'PayPal', 'General Payment', {paypal: {merchant: 'Valve', description: 'General Payment'}}],
    [date, -675, 'PayPal', '', {receipt: {source: 'PayPal', merchant: 'Eneba', description: 'Game key'}}],
    [date, -675, 'STEAMPOWERED.COM', 'Compra con tarjeta'],
    [date, -675, 'Eneba Games', 'Pagament amb targeta'],
    [date, -675, 'PAYPAL *STEAM SPA', 'General Payment'],
    [date, -675, 'VALVE INDUSTRIAL CONTROLS', 'General Payment'],
    [date, -675, 'Transfer recipient', 'Traspaso emitido a Valve Corporation'],
    [date, -675, 'PAYPAL *STEAM', 'Pago por PayPal', {category: 'Groceries'}],
  ]);
  assert.deepEqual(purchases.transactions.map(row => row.category),
    [...Array(6).fill('Video games'), 'Needs review', 'Needs review', 'Needs review', 'Groceries']);
  assert.equal(purchases.transactions[8].possible, true);
  assert.equal(purchases.total, 6750);
  assert.deepEqual(purchases.groups.find(group => group.name === 'Entertainment').categories,
    [{name: 'Video games', cents: 4050}]);
});

test('matched receipt text can fall back to the PayPal item and keep generic Google charges in review', () => {
  const date = '2026-06-30';
  const wallet = [date, -675, 'Google Payment Ireland Limited', 'General Payment',
    {paypalOverview: {text: ['YouTube Music Premium']}}];
  const receipt = {source: 'PayPal', merchant: 'Google', description: 'Order payment'};
  const paypal = paypalWalletReceipts([['wallet-id', wallet]], [], new Map([['wallet-id', receipt]])).get('wallet-id');
  const purchases = summarize([
    [date, -675, 'PAYPAL *GOOGLE', 'General Payment', {paypal}],
    [...wallet.slice(0, 4), {paypal}],
    [date, -675, 'PAYPAL *GOOGLE', 'General Payment', {receipt}],
    [date, -675, 'PAYPAL *GOOGLEONE', 'Google One'],
    [date, -675, 'PAYPAL *GOOGLE', 'YOUTUBEPREMIUM'],
    [date, -675, 'PAYPAL *GOOGLE', 'General Payment', {paypal: {merchant: 'Google Ireland Limited', description: 'Google Cloud'}}],
  ]);
  assert.deepEqual(purchases.transactions.map(row => row.category),
    ['Streaming & music', 'Streaming & music', 'Needs review', 'Cloud storage', 'Streaming & music', 'Hosting & domains']);
  assert.equal(purchases.transactions[0].party, 'YouTube Music Premium');
  assert.equal(purchases.needsReview.length, 1);
});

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
  assert.equal((await auth('options', {signup: true})).status, 403);
  assert.equal((await auth('options', {signup: true, code})).status, 403);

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

test('overnight sync is paused even when the previous preference was enabled', async () => {
  const {env, DB} = fixture();
  await DB.prepare('UPDATE sync_state SET nightly = 1 WHERE id = 1').run();
  await Worker.scheduled({scheduledTime: Date.parse('2026-12-01T00:00:00Z')}, {...env, DATA_KEY: undefined});
  const state = await DB.prepare('SELECT status, last_sync FROM sync_state WHERE id = 1').first();
  assert.equal(state.status, null);
  assert.equal(state.last_sync, null);
});

test('histogram scale rounds to a nearby ceiling while keeping readable intervals', () => {
  assert.deepEqual(trendScale(210_000), {step: 75_000, intervals: 3, upper: 225_000});
  assert.equal(trendScale(299_900).upper, 300_000);
  assert.deepEqual(trendScale(0), {step: 100, intervals: 3, upper: 300});
  for (const maximum of [301, 800, 2300, 9000, 21_001, 38_004, 189_005, 310_006, 999_999]) {
    const scale = trendScale(maximum);
    assert.ok(scale.upper >= maximum && scale.upper <= maximum * 1.33);
    assert.ok(scale.intervals >= 3 && scale.intervals <= 6);
  }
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
  let requestedAccess;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.enablebanking.com');
    if (url.pathname === '/aspsps') return Response.json({aspsps: [
      {name: 'ING', country: 'ES', psu_types: ['personal'], maximum_consent_validity: 15_552_000},
    ]});
    assert.equal(url.pathname, '/auth');
    assert.equal(init.method, 'POST');
    requestedAccess = JSON.parse(init.body).access;
    return Response.json({url: approvalUrl});
  });
  for (const host of ['auth.enablebanking.com', 'tilisy.enablebanking.com']) {
    approvalUrl = `https://${host}/ais/start?sessionid=synthetic`;
    const extendedHistory = host === 'auth.enablebanking.com';
    assert.deepEqual(await client.start('state', extendedHistory ? undefined : false), {url: approvalUrl, bank: 'ING'});
    assert.equal(requestedAccess.transactions_extended_history, extendedHistory);
    assert.equal(requestedAccess.transactions, true);
    assert.equal(requestedAccess.balances, false);
  }
  for (approvalUrl of [
    'https://tilisy.enablebanking.com.example.test/ais/start',
    'https://user@tilisy.enablebanking.com/ais/start',
    'http://tilisy.enablebanking.com/ais/start',
    'https://tilisy.enablebanking.com/pis/start',
  ]) await assert.rejects(client.start('state'), /unexpected approval link/);
});

test('a standard ING connection requests extended history and returns to the automatic import', async t => {
  const {env, DB} = fixture();
  const {privateKey} = generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
  });
  env.ENABLE_BANKING_APP_ID = crypto.randomUUID();
  env.ENABLE_BANKING_PRIVATE_KEY = privateKey;
  const session = token();
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires) VALUES (?, ?, ?)')
    .bind(hash(session).toString('hex'), token(), Date.now() + 60_000).run();
  const cookie = `${sessionName}=${session}`;
  let state;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.enablebanking.com');
    if (url.pathname === '/application') return Response.json({environment: 'PRODUCTION', active: true,
      services: ['AIS'], redirect_urls: [`${origin}/auth/callback`]});
    if (url.pathname === '/aspsps') return Response.json({aspsps: [
      {name: 'ING', country: 'ES', psu_types: ['personal'], maximum_consent_validity: 15_552_000},
    ]});
    if (url.pathname === '/auth') {
      const request = JSON.parse(init.body);
      assert.equal(request.access.transactions, true);
      assert.equal(request.access.balances, false);
      assert.equal(request.access.transactions_extended_history, true);
      state = request.state;
      return Response.json({url: 'https://auth.enablebanking.com/ais/start?sessionid=synthetic'});
    }
    assert.equal(url.pathname, '/sessions');
    assert.deepEqual(JSON.parse(init.body), {code: 'approval'});
    return Response.json({aspsp: {name: 'ING', country: 'ES'}, psu_type: 'personal',
      access: {transactions: true, valid_until: '9998-12-31T23:59:59Z'},
      accounts: [{identification_hash: 'test-account', uid: crypto.randomUUID(), currency: 'EUR'}]});
  });
  const started = await Worker.fetch(new Request(`${origin}/api/connect`, {method: 'POST', headers: {cookie, origin}}), env);
  assert.equal(started.status, 200);
  assert.ok(state);
  const approved = await Worker.fetch(new Request(`${origin}/auth/callback?code=approval&state=${state}`, {headers: {cookie}}), env);
  assert.equal(approved.status, 303);
  assert.equal(approved.headers.get('location'), '/?approval=history');
  const connection = await readVault(DB, await vaultKey(env), 'connection');
  assert.equal(connection.extendedHistory, true);
});

test('one passkey can import and review distinct accounts without moving the original archive', async t => {
  const {env, DB} = fixture();
  const {privateKey} = generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
  });
  env.ENABLE_BANKING_APP_ID = crypto.randomUUID();
  env.ENABLE_BANKING_PRIVATE_KEY = privateKey;
  const [owner, guest] = [token(), token()];
  const guestId = crypto.randomUUID();
  await DB.prepare('INSERT INTO guest_auth VALUES (?, ?, ?, 0)').bind(guestId, token(), 'guest-key').run();
  await DB.prepare('INSERT INTO guest_sync_state (id) VALUES (?)').bind(guestId).run();
  for (const [session, user] of [[owner, 'owner'], [guest, guestId]]) {
    await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires, user_id) VALUES (?, ?, ?, ?)')
      .bind(hash(session).toString('hex'), token(), Date.now() + 60_000, user).run();
  }
  const get = (path, session = owner) => Worker.fetch(new Request(origin + path, {headers: {
    cookie: `${sessionName}=${session}`,
  }}), env);
  const post = (path, body, session = owner) => Worker.fetch(new Request(origin + path, {method: 'POST',
    headers: {cookie: `${sessionName}=${session}`, origin}, body: JSON.stringify(body)}), env);
  const json = async response => {
    const result = await response;
    assert.equal(result.status, 200);
    return result.json();
  };
  const date = new Date().toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  const key = await vaultKey(env);
  const archived = await seal(key, `month:${month}`, [['ref:same-reference', [date, -500, 'Original ING charge', '']]]);
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(month, archived).run();
  await writeVault(DB, key, 'connection', {account: 'old-ing', uid: crypto.randomUUID(), expires: '9998-12-31T23:59:59Z'});
  const caixa = await json(post('/api/workspaces', {name: 'Caixa account'}));
  const bbva = await json(post('/api/workspaces', {name: 'Savings'}));
  assert.deepEqual(await json(post('/api/workspaces', {name: ' savings '})), bbva);
  const primary = await json(get('/api/status'));
  assert.deepEqual(primary.workspaces, [{id: '', name: 'Main account'}, caixa, bbva]);
  assert.equal(primary.bank, 'ING');
  assert.deepEqual(await json(get('/api/status', guest)).then(result => result.workspaces), [{id: '', name: 'Main account'}]);
  const scoped = (slot, endpoint) => `/api/workspace/${slot.id}/${endpoint}`;
  assert.equal((await get(scoped(caixa, 'status'), guest)).status, 400);
  assert.equal((await post(scoped(caixa, 'sync'), {}, guest)).status, 400);
  assert.equal((await get(`/?workspace=${caixa.id}`, guest)).headers.get('location'), '/');
  assert.deepEqual(await json(get(scoped(caixa, 'status'))).then(result => result.months), []);
  const accounts = new Map([
    ['CaixaBank', {identification_hash: 'caixa', uid: crypto.randomUUID(), currency: 'EUR'}],
    ['BBVA', {identification_hash: 'bbva', uid: crypto.randomUUID(), currency: 'EUR'}],
  ]);
  const pending = new Map();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.enablebanking.com');
    if (url.pathname === '/application') return Response.json({environment: 'PRODUCTION', active: true,
      services: ['AIS'], redirect_urls: [`${origin}/auth/callback`]});
    if (url.pathname === '/aspsps') return Response.json({aspsps: ['ING', ...accounts.keys()].map(name =>
      ({name, country: 'ES', psu_types: ['personal'], maximum_consent_validity: 86400}))});
    if (url.pathname === '/auth') {
      const {state, aspsp, redirect_url} = JSON.parse(init.body);
      assert.equal(redirect_url, `${origin}/auth/callback`);
      pending.set(aspsp.name, state);
      return Response.json({url: 'https://auth.enablebanking.com/ais/start?sessionid=synthetic'});
    }
    if (url.pathname === '/sessions') {
      const {code: name} = JSON.parse(init.body);
      const account = accounts.get(name);
      const shared = name === 'CaixaBank' ? [{...account, identification_hash: 'another', uid: crypto.randomUUID()}] : [];
      return Response.json({aspsp: {name, country: 'ES'}, psu_type: 'personal', access: {transactions: true,
        valid_until: '9998-12-31T23:59:59Z'}, accounts: [account, ...shared]});
    }
    const [name] = [...accounts].find(([, account]) => url.pathname === `/accounts/${account.uid}/transactions`);
    return Response.json({transactions: [row(date, {remittance_information: [`${name} fixture charge`], entry_reference: 'same-reference'})]});
  });
  assert.deepEqual((await json(get('/api/banks'))).banks, ['ING']);
  assert.deepEqual((await json(get(scoped(caixa, 'banks')))).banks, ['BBVA', 'CaixaBank', 'ING']);
  await json(post(scoped(caixa, 'connect'), {bank: 'CaixaBank'}));
  await json(post(scoped(bbva, 'connect'), {bank: 'BBVA'}));
  const callback = (bank, state = pending.get(bank)) => `/auth/callback?${new URLSearchParams({code: bank, state})}`;
  const forged = `${caixa.id}.${pending.get('BBVA').split('.')[1]}`;
  assert.equal((await get(callback('CaixaBank', forged))).headers.get('location'), `/?approval=retry&workspace=${caixa.id}`);
  assert.equal((await get(callback('BBVA'))).headers.get('location'), `/?approval=history&workspace=${bbva.id}`);
  assert.equal((await get(callback('CaixaBank'))).headers.get('location'), `/?approval=choose&workspace=${caixa.id}`);
  const selection = (await json(get(scoped(caixa, 'status')))).selection;
  assert.equal((await post(scoped(bbva, 'bank-account'), {index: 0, nonce: selection.nonce})).status, 400);
  await json(post(scoped(caixa, 'bank-account'), {index: 0, nonce: selection.nonce}));
  for (const [slot, bank] of [[caixa, 'CaixaBank'], [bbva, 'BBVA']]) {
    await json(post(scoped(slot, 'sync'), {extendedHistory: true}));
    const status = await json(get(scoped(slot, 'status')));
    const rows = await json(get(scoped(slot, `month?month=${month}`)));
    assert.equal(status.bank, bank);
    assert.deepEqual(rows.map(item => item[3]), [`${bank} fixture charge`]);
    if (slot === caixa) await json(post(scoped(slot, 'category-review'), {month, revision: status.lastSync, index: 0, category: 'Groceries'}));
    else assert.equal(rows[0][4]?.category, undefined);
  }
  assert.deepEqual((await json(get(`/api/month?month=${month}`))).map(item => item[2]), ['Original ING charge']);
  assert.equal((await post(scoped(caixa, 'workspace-name'), {name: 'Someone else'}, guest)).status, 400);
  assert.equal((await post('/api/workspace-name', {name: 'Savings'})).status, 400);
  assert.deepEqual(await json(post('/api/workspace-name', {name: 'ING daily banking'})), {id: '', name: 'ING daily banking'});
  assert.deepEqual(await json(post('/api/workspace-name', {name: 'ING daily banking'})), {id: '', name: 'ING daily banking'});
  assert.equal((await post(scoped(bbva, 'workspace-name'), {name: 'ING daily banking'})).status, 400);
  assert.deepEqual(await json(post(scoped(bbva, 'workspace-name'), {name: 'BBVA savings'})), {id: bbva.id, name: 'BBVA savings'});
  assert.deepEqual((await json(get('/api/status'))).workspaces.map(item => item.name), ['ING daily banking', 'BBVA savings', 'Caixa account']);
  assert.equal((await json(get(scoped(bbva, 'status')))).bank, 'BBVA');
  assert.deepEqual([...(await DB.prepare('SELECT payload FROM months WHERE month = ?').bind(month).first()).payload],
    [...new Uint8Array(archived)]);
});

test('default account naming preserves custom names added before the terminology change', async () => {
  const {DB} = fixture();
  const saved = {id: crypto.randomUUID(), name: 'Main account'};
  const insert = (id, name) => DB.prepare('INSERT INTO account_workspaces (id, user_id, name) VALUES (?, ?, ?)')
    .bind(id, 'owner', name).run();
  const accounts = async () => (await listWorkspaces(DB, 'owner')).map(item => ({...item}));
  await insert(saved.id, saved.name);
  assert.deepEqual(await accounts(), [{id: '', name: 'Main account (2)'}, saved]);
  await insert('main:owner', 'Day-to-day banking');
  assert.deepEqual(await accounts(), [{id: '', name: 'Day-to-day banking'}, saved]);
});

test('a second ING workspace requires a linked account that is unused in that sign-in', async t => {
  const {env, DB} = fixture();
  const {privateKey} = generateKeyPairSync('rsa', {
    modulusLength: 2048, privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
  });
  env.ENABLE_BANKING_APP_ID = crypto.randomUUID();
  env.ENABLE_BANKING_PRIVATE_KEY = privateKey;
  const owner = token();
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires, user_id) VALUES (?, ?, ?, ?)')
    .bind(hash(owner).toString('hex'), token(), Date.now() + 60_000, 'owner').run();
  const send = (path, body) => Worker.fetch(new Request(origin + path, {method: body ? 'POST' : 'GET',
    headers: {cookie: `${sessionName}=${owner}`, origin}, body: body && JSON.stringify(body)}), env);
  const {id} = await (await send('/api/workspaces', {name: 'Second ING account'})).json();
  const {id: otherId} = await (await send('/api/workspaces', {name: 'Other ING account'})).json();
  const ends = '9998-12-31T23:59:59Z';
  const key = await vaultKey(env);
  const original = {account: 'old-ing', uid: crypto.randomUUID(), expires: ends};
  await writeVault(DB, key, 'connection', original);
  const oldAccount = {identification_hash: 'existing', identification_hashes: ['old-ing'], uid: crypto.randomUUID(), currency: 'EUR'};
  const newAccount = {identification_hash: 'new-ing', uid: crypto.randomUUID(), currency: 'EUR'};
  const thirdAccount = {identification_hash: 'third-ing', uid: crypto.randomUUID(), currency: 'EUR'};
  let state;
  let accounts;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname === '/application') return Response.json({environment: 'PRODUCTION', active: true,
      services: ['AIS'], redirect_urls: [`${origin}/auth/callback`]});
    if (url.pathname === '/aspsps') return Response.json({aspsps: [
      {name: 'ING', country: 'ES', psu_types: ['personal'], maximum_consent_validity: 86400},
    ]});
    if (url.pathname === '/auth') {
      state = JSON.parse(init.body).state;
      return Response.json({url: 'https://auth.enablebanking.com/ais/start?sessionid=synthetic'});
    }
    assert.equal(url.pathname, '/sessions');
    return Response.json({aspsp: {name: 'ING Direct', country: 'ES'}, psu_type: 'personal',
      access: {transactions: true, valid_until: ends}, accounts});
  });
  const approve = async (slot, results, outcome) => {
    accounts = results;
    assert.equal((await send(`/api/workspace/${slot}/connect`, {bank: 'ING'})).status, 200);
    const callback = await send(`/auth/callback?${new URLSearchParams({code: 'approval', state})}`);
    assert.equal(callback.headers.get('location'), `/?approval=${outcome}&workspace=${slot}`);
  };
  await approve(id, [], 'link-account');
  await approve(id, [oldAccount], 'used-account');
  assert.equal((await (await send(`/api/workspace/${id}/status`)).json()).bank, null);
  await approve(otherId, [oldAccount, newAccount, thirdAccount], 'choose');
  const {selection} = await (await send(`/api/workspace/${otherId}/status`)).json();
  assert.equal(selection.labels.length, 2);
  await approve(id, [oldAccount, newAccount], 'history');
  const scope = `workspace:${id}`;
  const added = await readVault(DB, await vaultKey(env, scope), `${scope}:connection`);
  assert.equal(added.account, 'new-ing');
  assert.equal(added.uid, newAccount.uid);
  assert.deepEqual(await readVault(DB, key, 'connection'), original);
  const duplicate = await send(`/api/workspace/${otherId}/bank-account`, {index: 0, nonce: selection.nonce});
  assert.equal(duplicate.status, 400);
  assert.match((await duplicate.json()).error, /already use/);
  assert.equal((await send(`/api/workspace/${otherId}/bank-account`, {index: 1, nonce: selection.nonce})).status, 200);
});

test('one bank approval renews an existing ING account and assigns a second without replacing archived history', async t => {
  const {env, DB} = fixture();
  const {privateKey} = generateKeyPairSync('rsa', {modulusLength: 2048, privateKeyEncoding: {type: 'pkcs8', format: 'pem'}});
  env.ENABLE_BANKING_APP_ID = crypto.randomUUID();
  env.ENABLE_BANKING_PRIVATE_KEY = privateKey;
  const owner = token();
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires, user_id) VALUES (?, ?, ?, ?)')
    .bind(hash(owner).toString('hex'), token(), Date.now() + 60_000, 'owner').run();
  const send = (path, body) => Worker.fetch(new Request(origin + path, {method: body ? 'POST' : 'GET',
    headers: {cookie: `${sessionName}=${owner}`, origin}, body: body && JSON.stringify(body)}), env);
  const json = async response => {
    const result = await response;
    assert.equal(result.status, 200);
    return result.json();
  };
  const key = await vaultKey(env);
  const month = '2025-11';
  const payload = new Uint8Array(await seal(key, `month:${month}`,
    [['old', ['2025-11-05', -123, 'Old merchant', '', {category: 'Groceries'}]]]));
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(month, payload).run();
  const ends = '9998-12-31T23:59:59Z';
  await writeVault(DB, key, 'connection', {account: 'old-ing', uid: crypto.randomUUID(), expires: ends});
  const savings = await json(send('/api/workspaces', {name: 'Savings'}));
  const archive = await json(send('/api/workspaces', {name: 'Legacy archive'}));
  const archiveScope = `workspace:${archive.id}:${month}`;
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(archiveScope, Uint8Array.of(0)).run();
  const account = (hash, lastFour, alternate) => ({uid: crypto.randomUUID(), identification_hash: hash,
    identification_hashes: alternate ? [alternate] : [], currency: 'EUR', account_id: {iban: `ES0000${lastFour}`}});
  const main = account('new-hash', 1111, 'old-ing');
  const other = account('new-ing', 2222);
  let state;
  let approvals = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname === '/application') return Response.json({environment: 'PRODUCTION', active: true,
      services: ['AIS'], redirect_urls: [`${origin}/auth/callback`]});
    if (url.pathname === '/aspsps') return Response.json({aspsps: ['ING', 'BBVA'].map(name =>
      ({name, country: 'ES', psu_types: ['personal'], maximum_consent_validity: 86400}))});
    if (url.pathname === '/auth') {
      const request = JSON.parse(init.body);
      state = request.state;
      assert.deepEqual(request.aspsp, {name: 'ING', country: 'ES'});
      assert.equal(request.access.transactions, true);
      assert.equal(request.access.balances, false);
      return Response.json({url: 'https://auth.enablebanking.com/ais/start?sessionid=synthetic'});
    }
    assert.equal(url.pathname, '/sessions');
    approvals++;
    return Response.json({aspsp: {name: 'ING Direct', country: 'ES'}, psu_type: 'personal', access: {
      transactions: true, valid_until: ends,
    }, accounts: [main, other, {...other, uid: crypto.randomUUID(), identification_hash: 'another-form',
      identification_hashes: [other.identification_hash]}]});
  });
  assert.deepEqual((await json(send('/api/banks?all=1'))).banks, ['BBVA', 'ING']);
  await json(send(`/api/workspace/${savings.id}/connect`, {bank: 'ING', bankFirst: true}));
  const callback = () => send(`/auth/callback?code=approved&state=${state}`);
  assert.equal((await callback()).headers.get('location'), `/?approval=assign-bank&workspace=${savings.id}`);
  assert.match((await callback()).headers.get('location'), /approval=retry/);
  assert.equal(approvals, 1);
  const {assignment} = await json(send('/api/bank-assignments'));
  assert.deepEqual(assignment.workspaces, [savings]);
  assert.deepEqual(assignment.accounts.map(({label, existing}) => ({label, existing})), [
    {label: 'Account ending in 1111', existing: {id: '', name: 'Main account'}},
    {label: 'Account ending in 2222', existing: null},
  ]);
  const assign = destination => send('/api/bank-assignments', {nonce: assignment.nonce, assignments: [
    {index: 0, destination: ''}, {index: 1, destination},
  ]});
  for (const invalid of ['', archive.id, crypto.randomUUID()]) assert.equal((await assign(invalid)).status, 400);
  assert.notEqual((await readVault(DB, key, 'connection')).uid, main.uid);
  assert.deepEqual((await json(assign(savings.id))).assigned, [
    {id: '', name: 'Main account', extendedHistory: false}, {...savings, extendedHistory: true},
  ]);
  assert.equal((await assign(savings.id)).status, 400);
  const renewed = await readVault(DB, key, 'connection');
  assert.equal(renewed.account, 'old-ing');
  assert.equal(renewed.uid, main.uid);
  const second = `workspace:${savings.id}`;
  assert.equal((await readVault(DB, await vaultKey(env, second), `${second}:connection`)).uid, other.uid);
  assert.deepEqual((await DB.prepare('SELECT payload FROM months WHERE month=?').bind(month).first()).payload, payload);
});

test('ING renewals prefer the primary account hash when linked accounts share alternate hashes', async () => {
  const {env, DB} = fixture();
  const primary = workspace(DB, await vaultKey(env));
  const pisoId = crypto.randomUUID();
  const pisoScope = `workspace:${pisoId}`;
  const piso = workspace(DB, await vaultKey(env, pisoScope), pisoScope);
  await DB.prepare('INSERT INTO account_workspaces (id, user_id, name) VALUES (?, ?, ?)').bind(pisoId, 'owner', 'Piso').run();
  const expires = '9998-12-31T23:59:59Z';
  const linked = {account: 'main-legacy', hashes: ['main-primary', 'shared-alternate'], uid: 'old-main', bank: 'ING', expires};
  const other = {account: 'piso-primary', hashes: ['piso-primary', 'shared-alternate'], uid: 'current-piso', bank: 'ING', expires};
  await primary.write('connection', linked);
  await piso.write('connection', other);
  const saveApproval = async account => {
    const approved = {account, hashes: [account, 'shared-alternate'], uid: 'fresh-main', bank: 'ING Direct', expires};
    await primary.write('bank-assignment', {bank: 'ING', nonce: 'matching-approval', created: Date.now(),
      accounts: [{connection: approved, label: 'Account ending in 1111'}]});
    return (await bankAssignments(env, primary, 'owner')).assignment;
  };
  const assign = destination => assignBankAccounts(env, primary, 'owner', {nonce: 'matching-approval', assignments: [{index: 0, destination}]});
  const ambiguous = await saveApproval('unknown-primary');
  assert.deepEqual(ambiguous.accounts.map(({blocked, existing}) => ({blocked, existing})), [{blocked: true, existing: null}]);
  await assert.rejects(assign(''), /different destination/);
  const exact = await saveApproval('main-primary');
  assert.deepEqual(exact.accounts.map(({blocked, existing}) => ({blocked, existing})),
    [{blocked: false, existing: {id: '', name: 'Main account'}}]);
  await assert.rejects(assign(pisoId), /current account/);
  await assign('');
  assert.equal((await primary.read('connection')).uid, 'fresh-main');
  assert.equal((await primary.read('connection')).account, 'main-legacy');
  assert.deepEqual(await piso.read('connection'), other);
});

test('public passkey signup and existing invitations keep bank credentials and data isolated', async t => {
  const {env, DB} = fixture();
  const address = '192.0.2.1';
  let throttled = false;
  env.SIGNUP_LIMITER = {async limit({key}) {
    assert.equal(key, hash(address).toString('hex'));
    return {success: !throttled};
  }};
  const key = await vaultKey(env);
  const date = new Date().toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  const ownerSync = new Date(Date.now() - 3_600_000).toISOString();
  await DB.prepare('INSERT INTO owner_auth VALUES (1, ?, ?, 0)').bind(token(), 'owner-public-key').run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(ownerSync).run();
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(month,
    await seal(key, `month:${month}`, [['owner-reference', [date, -500, 'Original owner merchant', '']]])).run();
  await writeVault(DB, key, 'connection', {account: 'owner-account', uid: 'owner-secret-uid', expires: '9998-12-31T23:59:59Z'});
  const ownerSecret = token();
  // Pre-migration callers inserted sessions without a tenant field.
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires) VALUES (?, ?, ?)')
    .bind(hash(ownerSecret).toString('hex'), token(), Date.now() + 60_000).run();
  const ownerCookie = `${sessionName}=${ownerSecret}`;
  const get = (path, cookie) => Worker.fetch(new Request(`${origin}${path}`, {headers: {cookie: cookie ?? ''}}), env);
  const post = (path, body, cookie = '', headers = {}) => Worker.fetch(new Request(`${origin}${path}`, {
    method: 'POST', headers: {origin, cookie, ...headers}, body: JSON.stringify(body),
  }), env);
  const passkey = (path, body, cookie, headers = {}) =>
    post(`/auth/passkey/${path}`, body, cookie, {'cf-connecting-ip': address, ...headers});
  const cookie = response => response.headers.getSetCookie()[0].split(';', 1)[0];
  const clientData = (type, challenge) => Buffer.from(JSON.stringify({type, challenge, origin}));
  const authenticator = () => {
    const pair = generateKeyPairSync('ec', {namedCurve: 'prime256v1'});
    const {x, y} = pair.publicKey.export({format: 'jwk'});
    const id = token();
    const rp = hash('bank-expenses.test');
    const identity = {id, rawId: id, type: 'public-key', clientExtensionResults: {}};
    return {
      registration(challenge) {
        const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x, 'base64url'),
          Buffer.from('225820', 'hex'), Buffer.from(y, 'base64url')]);
        const data = Buffer.concat([rp, Buffer.from([0x45]), Buffer.alloc(20), Buffer.from([0, 32]), Buffer.from(id, 'base64url'), cose]);
        const attestation = Buffer.concat([Buffer.from('a363666d74646e6f6e656761747453746d74a068617574684461746158', 'hex'),
          Buffer.from([data.length]), data]);
        return {...identity, response: {clientDataJSON: clientData('webauthn.create', challenge).toString('base64url'),
          attestationObject: attestation.toString('base64url')}};
      },
      assertion(challenge) {
        const data = Buffer.concat([rp, Buffer.from([0x05]), Buffer.alloc(4)]);
        const client = clientData('webauthn.get', challenge);
        const signature = sign('sha256', Buffer.concat([data, hash(client)]), pair.privateKey);
        return {...identity, response: {clientDataJSON: client.toString('base64url'), authenticatorData: data.toString('base64url'),
          signature: signature.toString('base64url')}};
      },
    };
  };

  const takeInvite = async () => {
    const response = await post('/api/invite', {}, ownerCookie);
    const {url} = await response.json();
    return new URLSearchParams(new URL(url).hash.slice(1)).get('invite');
  };
  const firstInvite = await takeInvite();
  const secondInvite = await takeInvite();
  const enroll = async (intent, wrongInvite) => {
    const device = authenticator();
    const options = await passkey('options', intent);
    const {publicKey: {challenge, user, authenticatorSelection}, register} = await options.json();
    assert.equal(register, true);
    assert.equal(user.displayName, 'BankExpenses personal account');
    assert.equal(authenticatorSelection.userVerification, 'required');
    const response = device.registration(challenge);
    const proof = {...intent, response};
    const challengeCookie = cookie(options);
    if (wrongInvite) assert.equal((await passkey('verify', {response, invite: wrongInvite}, challengeCookie)).status, 403);
    if (intent.signup) {
      assert.equal((await passkey('verify', {response}, challengeCookie)).status, 403);
      assert.equal((await passkey('verify', proof, challengeCookie, {origin: 'https://other.test'})).status, 403);
      const altered = challengeCookie.replace(/\.[0-9a-f-]{36}$/, `.${crypto.randomUUID()}`);
      assert.notEqual(altered, challengeCookie);
      assert.equal((await passkey('verify', proof, altered)).status, 403);
      throttled = true;
      assert.equal((await passkey('verify', proof, challengeCookie)).status, 429);
      throttled = false;
    }
    const accepted = await passkey('verify', proof, challengeCookie);
    assert.equal(accepted.status, 204);
    assert.equal((await passkey('verify', proof, challengeCookie)).status, 403);
    if (intent.invite) assert.equal((await passkey('options', intent)).status, 403);
    return {cookie: cookie(accepted), device, userId: user.id};
  };
  await enroll({invite: firstInvite}, secondInvite);
  assert.equal((await passkey('options', {signup: true, invite: secondInvite})).status, 403);
  const alice = await enroll({signup: true});
  const bob = await enroll({signup: true});
  assert.notEqual(alice.userId, bob.userId);
  assert.equal((await post('/api/invite', {}, alice.cookie)).status, 404);
  assert.equal((await post('/api/bank-certificate', {}, ownerCookie)).status, 404);
  assert.equal((await post('/api/connect', {bank: 'BBVA'}, bob.cookie)).status, 400);
  assert.equal((await post('/api/sync', {}, alice.cookie)).status, 400);
  assert.equal((await post('/api/nightly', {enabled: true}, ownerCookie)).status, 404);
  const status = async session => (await (await get('/api/status?user=owner', session)).json());
  const aliceState = await status(alice.cookie);
  assert.deepEqual(aliceState.months, []);
  assert.equal(aliceState.owner, false);
  assert.equal(aliceState.bankReady, false);
  assert.equal((await status(ownerCookie)).owner, true);
  assert.equal((await status(bob.cookie)).bankReady, false);
  const guestDashboard = await (await get('/', alice.cookie)).text();
  const dashboardHeader = guestDashboard.match(/<header class="top">[\s\S]*?<\/header>/)?.[0];
  assert.ok(dashboardHeader);
  assert.match(dashboardHeader, /id="export-options"[^>]*popovertarget="export-menu"/);
  assert.match(dashboardHeader, /id="export-menu" popover><button id="download"[\s\S]*?class="session-actions">\s*<button id="open-connect"[^>]*>Connect bank or wallet<\/button>\s*<button id="sign-out"/);
  assert.match(guestDashboard, /class="workspace-picker">\s*<div class="workspace-controls">[\s\S]*?id="active-workspace"[\s\S]*?<\/div>\s*<button id="sync"/);
  assert.match(guestDashboard, /<section id="spending-panel"[\s\S]*<section[^>]*id="trend-panel"/);
  assert.doesNotMatch(guestDashboard, /Excel workbook|Monthly Summary and Transactions/);
  const connectMenu = guestDashboard.match(/<dialog id="connect-dialog"[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(connectMenu);
  const firstTimeSetup = connectMenu.match(/<section id="bank-setup"[^>]* hidden>[\s\S]*?<\/section>/)?.[0];
  assert.ok(firstTimeSetup);
  const normalMenu = connectMenu.replace(firstTimeSetup, '');
  for (const id of ['callback', 'copy-callback', 'privacy-url', 'copy-privacy']) {
    assert.ok(firstTimeSetup.includes(`id="${id}"`));
    assert.ok(!normalMenu.includes(`id="${id}"`));
  }
  assert.match(normalMenu, /<header class="connect-heading">[\s\S]*aria-label="Close bank connection" data-close="connect-dialog"><\/button>\s*<\/header>/);
  assert.match(normalMenu, /class="field-row bank-provider-controls">\s*<select id="bank-name"[\s\S]*?<\/select>\s*<button id="authorize"/);
  assert.match(normalMenu, /id="authorize"[\s\S]*class="gmail-import-controls">\s*<button id="gmail-import-info"[^>]*>\?<\/button>\s*<iframe id="gmail-import-frame"/);
  assert.match(normalMenu, /id="authorize"[\s\S]*id="receipt-setup"[\s\S]*<summary>Forward purchase receipts <span>\(optional\)<\/span><\/summary>/);
  assert.doesNotMatch(normalMenu, /YouTube Premium|>Close<\/button>/);
  const aliceCallback = new URL((await status(alice.cookie)).callback).pathname;
  assert.equal((await get(aliceCallback, bob.cookie)).status, 403);
  assert.equal((await get(aliceCallback, ownerCookie)).status, 403);
  assert.equal((await get('/bank-connector.mjs', alice.cookie)).status, 404);
  assert.equal((await post('/api/connector-grant', {}, alice.cookie)).status, 404);

  const banks = ['Banco Sabadell', 'Banco Santander', 'BBVA', 'CaixaBank', 'ING'];
  const applications = new Map();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.enablebanking.com');
    const [header, claims, signature] = init.headers.authorization.slice(7).split('.');
    const id = JSON.parse(Buffer.from(header, 'base64url')).kid;
    const app = applications.get(id);
    if (!app || !verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), app.certificate.publicKey, Buffer.from(signature, 'base64url')))
      return new Response(null, {status: 401});
    if (url.pathname === '/application') return Response.json({environment: 'PRODUCTION', active: true,
      services: app.services, redirect_urls: [app.callback]});
    if (url.pathname === '/aspsps') {
      assert.equal(url.searchParams.get('country'), 'ES');
      assert.equal(url.searchParams.get('service'), 'AIS');
      assert.equal(url.searchParams.get('psu_type'), 'personal');
      return Response.json({aspsps: [...banks.map(name => ({country: 'ES', psu_types: ['personal'],
        name, maximum_consent_validity: 86400})), {country: 'FR', psu_types: ['personal'], name: 'French bank', maximum_consent_validity: 86400},
      {country: 'ES', psu_types: ['business'], name: 'Business bank', maximum_consent_validity: 86400}]});
    }
    if (url.pathname === '/auth') {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.aspsp, {country: 'ES', name: app.bank});
      assert.equal(body.redirect_url, app.callback);
      assert.equal(body.access.transactions, true);
      assert.equal(body.access.balances, false);
      assert.equal(body.access.transactions_extended_history, true);
      app.state = body.state;
      return Response.json({url: 'https://auth.enablebanking.com/ais/start?sessionid=synthetic'});
    }
    if (url.pathname === '/sessions') {
      assert.equal(JSON.parse(init.body).code, app.approval);
      return Response.json({aspsp: {name: app.bank, country: 'ES'}, psu_type: 'personal', access: {transactions: true,
        valid_until: new Date(Date.now() + 60_000).toISOString()}, accounts: app.accounts});
    }
    const accountIndex = app.accounts.findIndex(account => url.pathname === `/accounts/${account.uid}/transactions`);
    assert.notEqual(accountIndex, -1);
    const merchant = accountIndex ? `${app.merchant} second account` : app.merchant;
    return Response.json({transactions: [row(date, {remittance_information: [merchant], entry_reference: 'same-reference'})]});
  });
  const setup = async (session, bank, merchant, multiple = false) => {
    const cert = await post('/api/bank-certificate', {}, session);
    assert.equal(cert.status, 200);
    const {certificate, privateKey} = await cert.json();
    assert.equal(privateKey, undefined);
    const parsed = new X509Certificate(certificate);
    assert.ok(parsed.verify(parsed.publicKey));
    const repeated = await post('/api/bank-certificate', {}, session);
    assert.equal((await repeated.json()).certificate, certificate);
    const id = crypto.randomUUID();
    const account = {uid: crypto.randomUUID(), identification_hash: `${bank}-account`, currency: 'EUR', account_id: {iban: 'ES00001111'}};
    const app = {id, certificate: parsed, bank, merchant, callback: (await status(session)).callback, approval: token(),
      services: ['AIS', 'PIS'], accounts: multiple ? [account, {...account, uid: crypto.randomUUID(), identification_hash: 'another-account',
        account_id: {iban: 'ES00002222'}}, {...account, uid: crypto.randomUUID(), identification_hash: 'business', usage: 'ORGA'}] : [account]};
    applications.set(id, app);
    assert.equal((await post('/api/bank-application', {applicationId: id}, session)).status, 400);
    app.services = ['AIS'];
    assert.equal((await post('/api/bank-application', {applicationId: id}, session)).status, 200);
    assert.equal((await status(session)).bankReady, true);
    const choices = await get('/api/banks', session);
    assert.deepEqual((await choices.json()).banks, [...banks].sort((a, b) => a.localeCompare(b, 'es')));
    assert.equal((await post('/api/connect', {bank: 'French bank'}, session)).status, 400);
    assert.equal((await post('/api/connect', {bank}, session)).status, 200);
    return app;
  };
  const aliceApp = await setup(alice.cookie, 'CaixaBank', 'Alice merchant', true);
  assert.equal((await post('/api/bank-certificate', {}, bob.cookie)).status, 200);
  assert.equal((await post('/api/bank-application', {applicationId: aliceApp.id}, bob.cookie)).status, 400);
  assert.equal((await status(bob.cookie)).bankReady, false);
  const bobApp = await setup(bob.cookie, 'BBVA', 'Bob merchant');
  assert.notEqual(aliceApp.certificate.fingerprint256, bobApp.certificate.fingerprint256);
  const approvalPath = app => `${new URL(app.callback).pathname}?code=${app.approval}&state=${app.state}`;
  assert.equal((await get(approvalPath(aliceApp), bob.cookie)).status, 403);
  const selectedAlice = await get(approvalPath(aliceApp), alice.cookie);
  assert.equal(selectedAlice.headers.get('location'), '/?approval=choose');
  const selection = (await status(alice.cookie)).selection;
  assert.deepEqual(selection.labels, ['Account ending in 1111', 'Account ending in 2222']);
  assert.equal((await post('/api/bank-account', {nonce: selection.nonce, index: 0}, bob.cookie)).status, 400);
  assert.equal((await post('/api/bank-account', {nonce: selection.nonce, index: 0}, alice.cookie)).status, 200);
  assert.equal((await get(approvalPath(aliceApp), alice.cookie)).headers.get('location'), '/?approval=retry');
  assert.equal((await get(approvalPath(bobApp), bob.cookie)).headers.get('location'), '/?approval=history');
  assert.deepEqual((await (await get('/api/banks', alice.cookie)).json()).banks, ['CaixaBank']);
  assert.equal((await post('/api/connect', {bank: 'BBVA'}, alice.cookie)).status, 400);
  assert.equal((await post('/api/sync', {extendedHistory: true}, alice.cookie)).status, 200);
  assert.equal((await post('/api/sync', {extendedHistory: true}, bob.cookie)).status, 200);
  const monthly = async session => (await (await get(`/api/month?month=${month}`, session)).json());
  assert.deepEqual(await monthly(alice.cookie), [[date, -2649, '', 'Alice merchant']]);
  assert.deepEqual(await monthly(bob.cookie), [[date, -2649, '', 'Bob merchant']]);
  assert.deepEqual(await monthly(ownerCookie), [[date, -500, 'Original owner merchant', '']]);
  const guestChange = {month, revision: (await status(alice.cookie)).lastSync, index: 0, category: 'Gas'};
  assert.equal((await post('/api/category-review', {...guestChange, revision: ownerSync}, alice.cookie)).status, 400);
  assert.equal((await post('/api/category-review', guestChange, alice.cookie)).status, 200);
  assert.equal((await monthly(alice.cookie))[0][4].category, 'Gas');
  assert.equal((await monthly(bob.cookie))[0][4], undefined);
  assert.equal((await monthly(ownerCookie))[0][4], undefined);
  assert.notEqual((await status(alice.cookie)).lastSync, ownerSync);

  assert.equal((await post('/api/connect', {bank: 'CaixaBank', bankFirst: true}, alice.cookie)).status, 200);
  assert.equal((await get(approvalPath(aliceApp), alice.cookie)).headers.get('location'), '/?approval=assign-bank');
  assert.equal((await get(approvalPath(aliceApp), bob.cookie)).status, 403);
  const {assignment} = await (await get('/api/bank-assignments', alice.cookie)).json();
  assert.equal((await (await get('/api/bank-assignments', bob.cookie)).json()).assignment, null);
  assert.equal((await (await get('/api/bank-assignments', ownerCookie)).json()).assignment, null);
  const destinations = {nonce: assignment.nonce, assignments: [{index: 0, destination: ''}, {index: 1, destination: 'new'}]};
  assert.equal((await post('/api/bank-assignments', destinations, bob.cookie)).status, 400);
  const saved = await post('/api/bank-assignments', destinations, alice.cookie);
  assert.equal(saved.status, 200);
  const {assigned: [, created]} = await saved.json();
  assert.equal(created.name, 'CaixaBank · 2222');
  assert.equal((await post(`/api/workspace/${created.id}/sync`, {extendedHistory: true}, alice.cookie)).status, 200);
  assert.deepEqual(await (await get(`/api/workspace/${created.id}/month?month=${month}`, alice.cookie)).json(),
    [[date, -2649, '', 'Alice merchant second account']]);
  assert.equal((await get(`/api/workspace/${created.id}/status`, bob.cookie)).status, 400);
  assert.equal((await monthly(alice.cookie))[0][4].category, 'Gas');

  await passkey('logout', {}, alice.cookie);
  assert.equal((await get('/api/status', alice.cookie)).status, 403);
  const login = await passkey('options', {});
  const {publicKey: {challenge}} = await login.json();
  const signedIn = await passkey('verify', {response: alice.device.assertion(challenge)}, cookie(login));
  assert.equal(signedIn.status, 204);
  assert.equal((await monthly(cookie(signedIn)))[0][3], 'Alice merchant');
});

test('retries deduplicate references while preserving identical unreferenced purchases', () => {
  const date = '2026-12-01';
  const ref = row(date, {entry_reference: 'stable'});
  const records = collect([row(date), row(date), ref, ref, row(date, {status: 'PDNG'})], date, date);
  assert.deepEqual(summarize([...records.values()]).groups,
    [{name: 'Food & drink', cents: 7947, categories: [{name: 'Groceries', cents: 7947}]}]);
  assert.throws(() => collect([ref, {...ref, remittance_information: ['Cafe']}], date, date));
});

test('a transfer concept is preserved beside the bank description and does not change its identity', () => {
  const date = '2026-12-01';
  const movement = row(date, {creditor: {name: 'Cuenta destino'}, remittance_information: ['Traspaso interno emitido']});
  const original = collect([movement], date, date);
  const withConcept = collect([{...movement, note: 'Alquiler diciembre'}], date, date);
  assert.deepEqual([...withConcept.keys()], [...original.keys()]);
  const [record] = withConcept.values();
  assert.deepEqual(record.slice(2, 4), ['Cuenta destino', 'Traspaso interno emitido']);
  const {transactions, total, internalTotal} = summarize([record]);
  assert.equal(transactions[0].transferConcept, 'Alquiler diciembre');
  assert.equal(transactions[0].category, 'Internal transfer');
  assert.equal(total, 0);
  assert.equal(internalTotal, 2649);
});

test('bank sync reads exact transfer memos from the list or verified details and safely refreshes older history', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const store = workspace(DB, key);
  const day = ago => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  const older = day(180);
  const recent = day(2);
  const label = 'Traspaso interno emitido';
  const transfer = (date, id, fields) => row(date, {entry_reference: id, creditor: {name: 'Cuenta destino'},
    remittance_information: [label], ...fields});
  const old = transfer(older, 'old', {note: 'Lloguer d’agost | plaça 2'});
  const booked = [transfer(recent, 'detail', {transaction_id: 'details'}),
    transfer(recent, 'generic', {note: 'Traspaso emitido a CUENTA DESTINO'}),
    transfer(recent, 'unavailable', {transaction_id: 'unavailable'}),
    transfer(recent, 'labeled', {remittance_information: [`${label} | Concepto: Ático | plaza 4`], note: 'Sin concepto'}),
    transfer(recent, 'conflicting', {remittance_information: [label, 'Texto uno'], note: 'Texto dos'}),
    transfer(recent, 'ref-only', {remittance_information: [label, 'ABCD-123-456'], reference_number: 'ABCD-123-456'}),
    transfer(recent, 'bizum', {transaction_id: 'bizum-sync', creditor: {name: 'Friend'},
      remittance_information: ['Bizum enviado a Friend']})];
  await store.write('connection', {uid: 'test', bank: 'ING', extendedHistory: true, expires: '9998-12-31T23:59:59Z'});
  let limited = false;
  const windows = [];
  const details = [];
  const client = async () => ({check: async () => {},
    async *pages(uid, from, until) {
      assert.equal(uid, 'test');
      windows.push({from, until});
      if (limited && !until) throw new Error('Older history is no longer available');
      yield until ? booked : [old, ...booked];
    },
    async transactionDetails(_uid, id) {
      details.push(id);
      if (id === 'unavailable') throw new Error('Bank has no details');
      if (id === 'bizum-sync') return {booking_date: recent, credit_debit_indicator: 'DBIT', note: 'Concepto: Entrada concierto'};
      return {booking_date: recent, credit_debit_indicator: 'DBIT', remittance_information: [label, 'Concepte:  Lloguer — àtic'],
        transaction_amount: {currency: 'EUR', amount: '26.49'}};
    },
  });
  const {message} = await sync(env, key, null, client, {refreshHistory: true});
  assert.match(message, new RegExp(older));
  assert.deepEqual(windows, [{from: day(365), until: null}]);
  const monthly = async date => {
    const month = date.slice(0, 7);
    const snapshot = await store.snapshot(month);
    return reportRows(store, month, snapshot.payload);
  };
  assert.deepEqual((await monthly(recent)).map(record => record[4]?.transferConcept),
    ['Lloguer — àtic', undefined, undefined, 'Ático | plaza 4', undefined, undefined, 'Entrada concierto']);
  assert.equal((await monthly(older))[0][4].transferConcept, 'Lloguer d’agost | plaça 2');
  assert.deepEqual(details, ['details', 'unavailable', 'bizum-sync']);
  limited = true;
  const fallback = await sync(env, key, null, client, {refreshHistory: true});
  assert.match(fallback.message, /limited the refresh to recent history/);
  assert.equal(windows.at(-1).from, day(90));
  assert.equal((await monthly(older))[0][4].transferConcept, 'Lloguer d’agost | plaça 2');
  assert.deepEqual(details, ['details', 'unavailable', 'bizum-sync', 'unavailable']);
  assert.equal(summarize(await monthly(recent)).internalTotal, 6 * 2649);
});

test('checking archived transfer concepts uses exact bank records and preserves categories and exclusions', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const store = workspace(DB, key);
  const date = '2026-01-30';
  const month = '2026-01';
  const revision = '2026-12-03T10:00:00Z';
  const memo = 'Traspaso interno emitido';
  const bankRow = (id, fields = {}) => row(date, {remittance_information: [memo], creditor: {name: 'Cuenta destino'},
    entry_reference: id, ...fields});
  const entries = [
    ['ref:list', [date, -2649, 'Cuenta destino', memo]],
    ['ref:details', [date, -2649, 'Cuenta destino', memo, {category: 'Rent'}]],
    ['ref:no-id', [date, -2649, 'Cuenta destino', memo]],
    ['ref:generic', [date, -2649, 'Cuenta destino', memo]],
    ['ref:wrong', [date, -2649, 'Cuenta destino', memo]],
    ['ref:archived', [date, -2649, 'Cuenta destino', memo]],
    ['ref:count-spending', [date, -2649, 'Cuenta destino', memo, {category: 'Rent'}]],
    ['ref:external', [date, -2649, 'Landlord', 'Transferencia emitida', {category: 'Rent'}]],
    ['ref:bizum', [date, -2649, 'Friend', 'Bizum enviado a Friend']],
    ['ref:bizum-archived', [date, -2649, 'Friend', 'Bizum enviado a Friend. Concepto: Cena | postre']],
    ['ref:bizum-credit', [date, 2649, 'Friend', 'Bizum recibido de Friend']],
  ];
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)')
    .bind(month, await seal(key, `month:${month}`, entries)).run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(revision).run();
  await store.write('connection', {uid: 'test', bank: 'ING', expires: '9998-12-31T23:59:59Z'});
  const decisions = {'ref:count-spending': false};
  await store.write(`transfer-review:${month}`, decisions);
  const requests = [];
  const clientFactory = async () => ({
    async *pages(uid, from, until) {
      assert.deepEqual([uid, from, until], ['test', date, date]);
      yield [bankRow('list', {note: 'Alquiler desde listado'}),
        bankRow('details', {transaction_id: 'details'}), bankRow('no-id'),
        bankRow('generic', {transaction_id: 'generic'}), bankRow('wrong', {transaction_id: 'wrong'}),
        bankRow('external', {transaction_id: 'external'}), bankRow('count-spending', {transaction_id: 'count-spending'}),
        bankRow('bizum', {transaction_id: 'bizum-detail', creditor: {name: 'Friend'}, remittance_information: ['Bizum enviado a Friend']})];
    },
    async transactionDetails(_uid, id) {
      requests.push(id);
      if (id === 'generic') return {remittance_information: [memo, 'REF 123456789']};
      if (id === 'wrong') return {transaction_amount: {currency: 'EUR', amount: '1.00'}, note: 'Wrong transfer'};
      if (id === 'bizum-detail') return {note: 'Concepto: Restaurante'};
      return {remittance_information: [memo, 'Concepto: Lloguer gener']};
    },
  });
  await assert.rejects(checkTransferConcepts(store, {month, revision: 'stale'}, clientFactory), /history changed/);
  const result = await checkTransferConcepts(store, {month, revision}, clientFactory);
  assert.deepEqual(result, {checked: 8, available: 4, fromDetails: 2, detailReads: 4, noDetailId: 1,
    notMatched: 1, failures: 0});
  assert.deepEqual(requests, ['details', 'generic', 'wrong', 'bizum-detail']);
  const snapshot = await store.snapshot(month);
  assert.equal(snapshot.last_sync, revision);
  assert.deepEqual(await store.read(`transfer-review:${month}`), decisions);
  const updated = await reportRows(store, month, snapshot.payload);
  assert.deepEqual(updated.map(record => record.slice(0, 4)), entries.map(([, record]) => record.slice(0, 4)));
  const report = summarize(updated);
  assert.equal(report.internalTotal, 5 * 2649);
  assert.equal(report.total, 5 * 2649);
  assert.deepEqual(report.transactions.slice(-3).map(item => item.transferConcept), ['Restaurante', 'Cena | postre', undefined]);
  assert.deepEqual(report.transactions.slice(0, 2).map(item =>
    [item.transferConcept, item.category, item.manualCategory]), [
    ['Alquiler desde listado', 'Internal transfer', undefined],
    ['Lloguer gener', 'Rent', 'Rent'],
  ]);
});

test('importing concepts only updates unique archived internal debits and preserves purpose choices', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const store = workspace(DB, key);
  const month = '2026-02';
  const revision = '2026-12-03T10:00:00Z';
  const label = 'Traspaso interno emitido';
  const entries = [
    ['ref:target', ['2026-02-01', -53500, '', label, {category: 'Rent'}]],
    ['ref:duplicate-a', ['2026-02-02', -53500, '', label]],
    ['ref:duplicate-b', ['2026-02-02', -53500, '', label]],
    ['ref:external', ['2026-02-03', -53500, '', 'Transferencia emitida', {category: 'Rent'}]],
    ['ref:incoming', ['2026-02-04', 53500, '', 'Traspaso interno recibido']],
    ['ref:existing', ['2026-02-05', -53500, '', label, {transferConcept: 'Existing bank concept'}]],
  ];
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)')
    .bind(month, await seal(key, `month:${month}`, entries)).run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(revision).run();
  await store.write(`transfer-review:${month}`, {'ref:external': false});
  const input = concepts => importTransferConcepts(store, {month, revision, concepts});
  const concept = (day, value = 'Lloguer de prova') => ({date: `${month}-0${day}`, cents: -53500, concept: value});
  await assert.rejects(input([{...concept(1), date: '2026-02-31'}]), /valid date/);
  await assert.rejects(input([{...concept(1), cents: 53500}]), /negative EUR/);
  assert.deepEqual(await input([concept(1), concept(1), concept(2), concept(3), concept(4), concept(5)]),
    {imported: 1, alreadySaved: 0, noMatch: 2, conflict: 2});
  assert.deepEqual(await input([concept(1), concept(1, 'Conflicting memo')]),
    {imported: 0, alreadySaved: 0, noMatch: 0, conflict: 1});
  assert.deepEqual(await input([concept(1)]), {imported: 0, alreadySaved: 1, noMatch: 0, conflict: 0});
  const snapshot = await store.snapshot(month);
  assert.equal(snapshot.last_sync, revision);
  const archived = await store.decode(month, snapshot.payload);
  assert.equal(archived[0][1][4].category, 'Rent');
  assert.equal(archived[0][1][4].transferConcept, 'Lloguer de prova');
  assert.deepEqual(archived.slice(1), entries.slice(1));
  assert.deepEqual(await store.read(`transfer-review:${month}`), {'ref:external': false});
  const report = summarize(await reportRows(store, month, snapshot.payload));
  assert.equal(report.internalTotal, 3 * 53500);
  assert.equal(report.total, 2 * 53500);
});

test('PayPal imports retain payment references and leave other account currency checks intact', () => {
  const date = '2026-11-18';
  const bank = row(date, {creditor: {name: 'PAYPAL'}, entry_reference: 'bank-private-id',
    reference_number: 'ppReference101', remittance_information: ['Pago por PayPal']});
  const [imported] = collect([bank], date, date).values();
  assert.deepEqual(imported[4].paypalReferences, ['PPREFERENCE101']);
  const payment = row(date, {creditor: {name: 'PAYPAL'}, entry_reference: 'WALLET92111601',
    remittance_information: ['General Payment'], note: 'Merchant: Spotify'});
  const usd = row(date, {transaction_amount: {currency: 'USD', amount: '5.00'}});
  const [wallet] = collect([usd, payment], date, date, new Map(), new Map(), true).values();
  assert.deepEqual(wallet[4].paypalReferences, ['WALLET92111601']);
  assert.equal(wallet[4].paypalNote, 'Merchant: Spotify');
  assert.equal(wallet[3], 'General Payment');
  assert.throws(() => collect([usd], date, date), /outside this personal EUR/);
});

test('PayPal sync revisits the selected month, prioritizes its receipts and preserves history on provider refusal', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const dateAgo = days => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const date = dateAgo(40);
  const oldest = dateAgo(150);
  const month = date.slice(0, 7);
  const lastSync = `${dateAgo(1)}T07:00:00Z`;
  const old = ['ref:older-google', [date, -1299, 'PayPal', 'General Payment']];
  await writeVault(DB, key, 'connection', {uid: crypto.randomUUID(), bank: 'PayPal', expires: '9998-12-31T23:59:59Z'});
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(month, await seal(key, `month:${month}`, [old])).run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(lastSync).run();
  const payment = (id, day, value) => row(day, {entry_reference: id, transaction_id: id, creditor: {name: 'PayPal'},
    remittance_information: ['General Payment'], transaction_amount: {currency: 'EUR', amount: value}});
  const dates = [];
  const details = [];
  let restrictHistory = false;
  const client = () => ({
    async check() {},
    async *pages(uid, from) {
      dates.push(from);
      if (from <= date && restrictHistory) throw new Error('Provider history limited');
      yield [...Array.from({length: 12}, (_, index) => payment(`recent-${index}`, dateAgo(0), '7.00')),
        ...(from <= date ? [payment('older-google', date, '12.99')] : []),
        ...(from <= oldest ? [payment('oldest', oldest, '6.00')] : [])];
    },
    async transactionDetails(uid, id) {
      details.push(id);
      return id === 'older-google' ? {remittance_information: ['Pagament de YouTube Music Premium'], reference_number: 'SHARED1200998'} : {};
    },
  });
  const archived = async () => {
    const stored = await DB.prepare('SELECT payload FROM months WHERE month = ?').bind(month).first();
    return unseal(key, `month:${month}`, stored.payload);
  };
  assert.equal(importWindow(lastSync).from > date, true);
  await sync(env, key, null, client, {paypalMonth: month});
  assert.equal(dates[0] <= date, true);
  assert.equal(details[0], 'older-google');
  assert.equal(details.length, 12);
  const refreshed = await archived();
  assert.equal(refreshed.length, 1);
  assert.equal(refreshed[0][0], old[0]);
  assert.deepEqual(refreshed[0][1][4].paypalOverview.text, ['Pagament de YouTube Music Premium']);
  assert.deepEqual(refreshed[0][1][4].paypalOverview.references, ['SHARED1200998']);
  await sync(env, key, null, client, {paypalMonth: month});
  assert.equal(details.filter(id => id === 'older-google').length, 1);
  restrictHistory = true;
  assert.equal((await sync(env, key, null, client, {paypalMonth: month})).paypalHistoryLimited, true);
  assert.equal(dates.at(-1) > date, true);
  assert.deepEqual(await archived(), refreshed);
  restrictHistory = false;
  await sync(env, key, null, client, {paypalMonth: month, paypalHistory: true});
  assert.ok(dates.at(-1) > oldest);
  await writeVault(DB, key, 'connection', {uid: crypto.randomUUID(), bank: 'PayPal', expires: '9998-12-31T23:59:59Z', extendedHistory: true});
  const before = details.length;
  await sync(env, key, null, client, {paypalMonth: month, paypalHistory: true});
  assert.ok(dates.at(-1) <= oldest);
  assert.ok(details.slice(before).includes('oldest'));
  assert.ok(details.length - before <= 12);
});

test('PayPal reconciles shared references, reviews uncertain payments once, and scopes both sides to the signed-in user', async () => {
  const {env, DB} = fixture();
  const month = '2026-11';
  const revision = '2026-11-30T08:13:00.000Z';
  const share = 'PAYPAL100200300';
  const collision = 'PAYPAL123400009';
  const amountConflict = 'PAYPAL889900123';
  const ownerSession = token();
  const guestSession = token();
  const guest = crypto.randomUUID();
  await DB.prepare('INSERT INTO guest_auth VALUES (?, ?, ?, 0)').bind(guest, token(), 'synthetic').run();
  await DB.prepare('INSERT INTO guest_sync_state (id, last_sync) VALUES (?, ?)').bind(guest, revision).run();
  for (const [user, session] of [['owner', ownerSession], [guest, guestSession]]) {
    await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires, user_id) VALUES (?, ?, ?, ?)')
      .bind(hash(session).toString('hex'), token(), Date.now() + 60_000, user).run();
  }
  const request = (path, body, session = ownerSession, requestOrigin = origin) => Worker.fetch(new Request(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {cookie: session ? `${sessionName}=${session}` : '', origin: requestOrigin},
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  const ownerKey = await vaultKey(env);
  const account = async (label, bank, keyMonth, records, user = 'owner') => {
    const id = crypto.randomUUID();
    const scope = `workspace:${id}`;
    const key = await vaultKey(env, scope);
    await DB.prepare('INSERT INTO account_workspaces (id, user_id, name, last_sync) VALUES (?, ?, ?, ?)')
      .bind(id, user, label, revision).run();
    await writeVault(DB, key, `${scope}:connection`, {bank, uid: crypto.randomUUID()});
    if (records.length) await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)')
      .bind(`${scope}:${keyMonth}`, await seal(key, `month:${scope}:${keyMonth}`, records)).run();
    return id;
  };
  await writeVault(DB, ownerKey, 'connection', {bank: 'ING', uid: crypto.randomUUID()});
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(revision).run();
  const debit = (number, date, cents, refs = []) => [`ref:bank-${number}`,
    [date, -cents, 'PAYPAL', 'PayPal payments', {paypalReferences: refs}]];
  const bank = [
    debit(0, '2026-11-02', 1299, [share]),
    debit(1, '2026-11-09', 1900),
    debit(2, '2026-11-11', 1900),
    debit(3, '2026-11-22', 2700, [collision]),
    debit(4, '2026-11-24', 3000, [amountConflict]),
    debit(5, '2026-11-25', 5000),
    debit(6, '2026-11-27', 6000),
    debit(7, '2026-11-09', 1900),
    debit(8, '2026-11-24', 4100),
    debit(9, '2026-11-27', 7300),
    debit(10, '2026-11-24', 8900),
  ];
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)')
    .bind(month, await seal(ownerKey, `month:${month}`, bank)).run();
  const review = (index, choice, changes = {}, session = ownerSession, requestOrigin = origin) =>
    request('/api/paypal-review', {month, revision, index, choice, ...changes}, session, requestOrigin);
  const query = `?month=${month}&revision=${encodeURIComponent(revision)}`;
  const breakdown = async (id = '', session = ownerSession) => {
    const response = await request(`/api/${id ? `workspace/${id}/` : ''}paypal-breakdown${query}`, undefined, session);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual(await breakdown(), {source: false, synced: false, count: 11, matched: 0, pending: 0, unmatched: 11, rows: []});
  assert.equal((await request(`/api/paypal-breakdown${query}`, undefined, null)).status, 403);
  const firstWallet = await account('November PayPal', 'PayPal', month, [
    ['ref:wallet-1', ['2026-11-08', -1900, 'KFC', '']],
    ['ref:wallet-2', ['2026-11-10', -1900, 'MERCADONA', '']],
    [`ref:${collision}`, ['2026-11-22', -2700, 'Decathlon', '']],
    [`ref:${amountConflict}`, ['2026-11-24', -4300, 'Wallapop', '']],
    ['ref:funding', ['2026-11-24', -5000, 'ING', 'Bank transfer']],
    ['ref:refund', ['2026-11-26', 5000, 'Mercadona', 'Refund']],
    ['ref:amount-date', ['2026-11-21', -4100, 'PAYPAL', 'General Payment', {paypalNote: 'Merchant: Farmacia Central'}]],
    ['ref:delayed', ['2026-11-23', -7300, 'Consum', '']],
    ['ref:posts-first', ['2026-11-25', -8900, 'Glovo', '']],
  ]);
  const earlierWallet = await account('October PayPal', 'PayPal', '2026-10', [['ref:wallet-google-october', [
    '2026-10-30', -1299, 'Google', 'General Payment', {paypalOverview: {merchant: 'Google Commerce',
      text: ['YouTube Premium monthly membership'], references: [share]}},
  ]]]);
  const secondBank = await account('Another bank', 'BBVA', month, [debit(0, '2026-11-22', 2700, [collision])]);
  const isolated = await account('Guest PayPal', 'PayPal', month, [['ref:guest-only', ['2026-11-27', -6000, 'Guest merchant', '']]], guest);
  const syncTargets = async (id = '', session = ownerSession) => {
    const response = await request(`/api/${id ? `workspace/${id}/` : ''}sync-targets`, undefined, session);
    assert.equal(response.status, 200);
    return (await response.json()).targets.map(target => [target.id, target.bank]);
  };
  assert.deepEqual(await syncTargets(), [['', 'ING'], [firstWallet, 'PayPal'], [earlierWallet, 'PayPal']]);
  assert.deepEqual(await syncTargets(secondBank), [[secondBank, 'BBVA'], [firstWallet, 'PayPal'], [earlierWallet, 'PayPal']]);
  assert.deepEqual(await syncTargets(firstWallet), [[firstWallet, 'PayPal'], ['', 'ING'], [secondBank, 'BBVA']]);
  assert.deepEqual(await syncTargets('', guestSession), []);
  assert.deepEqual(await syncTargets(isolated, guestSession), [[isolated, 'PayPal']]);
  assert.equal((await request('/api/sync-targets', undefined, null)).status, 403);
  assert.equal((await request(`/api/workspace/${isolated}/paypal-breakdown${query}`)).status, 400);
  assert.equal((await request(`/api/workspace/${secondBank}/paypal-breakdown${query}`, undefined, guestSession)).status, 400);
  assert.deepEqual(await breakdown('', guestSession), {source: false, synced: false, count: 0, matched: 0, pending: 0, unmatched: 0, rows: []});
  const otherBankContext = await breakdown(secondBank);
  assert.equal(otherBankContext.rows[0].match, null);
  assert.equal(otherBankContext.rows[0].candidates[0].merchant, 'Decathlon');

  const initial = await breakdown();
  assert.equal(initial.source, true);
  assert.equal(initial.synced, true);
  const selected = index => initial.rows.find(item => item.index === index);
  assert.equal(selected(0).match.merchant, 'Google Commerce');
  assert.equal(selected(0).method, 'reference');
  assert.equal(selected(0).match.date, '2026-10-30');
  assert.deepEqual(selected(0).candidates, []);
  assert.deepEqual(selected(1).candidates.map(item => item.merchant), ['KFC', 'MERCADONA']);
  assert.equal(selected(2).match, null);
  assert.equal(selected(3).match, null);
  assert.equal(selected(3).candidates[0].merchant, 'Decathlon');
  assert.equal(selected(4).match, null);
  assert.equal(selected(4).candidates[0].cents, 4300);
  assert.equal(selected(5), undefined);
  assert.equal(selected(6), undefined);
  assert.equal(selected(8).match.merchant, 'Farmacia Central');
  assert.equal(selected(8).method, 'amount-date');
  assert.equal(selected(9).match, null);
  assert.equal(selected(9).candidates[0].merchant, 'Consum');
  assert.equal(selected(10).match, null);
  assert.equal(selected(10).candidates[0].merchant, 'Glovo');
  const stats = await (await request(`/api/paypal-breakdown${query}&summary=1`)).json();
  assert.deepEqual(stats, {source: true, synced: true, count: 11, matched: 2, pending: 7, unmatched: 2});
  assert.equal(JSON.stringify(initial).includes('wallet-1'), false);

  const candidate = selected(1).candidates[0].token;
  assert.equal((await review(1, candidate, {revision: 'stale'})).status, 400);
  assert.equal((await review(1, '0'.repeat(64))).status, 400);
  assert.equal((await review(1, candidate, {}, guestSession)).status, 400);
  assert.equal((await review(1, candidate, {}, ownerSession, 'https://other.example')).status, 403);
  assert.equal((await review(8, null)).status, 200);
  assert.equal((await breakdown()).rows.find(item => item.index === 8).match, null);
  assert.equal((await review(8, 'reset')).status, 200);
  assert.equal((await breakdown()).rows.find(item => item.index === 8).method, 'amount-date');
  const before = await (await request(`/api/month${query}`)).json();
  const categorized = summarize(before);
  assert.equal(categorized.transactions[0].party, 'YouTube Premium');
  assert.equal(categorized.transactions[0].category, 'Streaming & music');
  assert.deepEqual(categorized.transactions[0].tags, ['Subscription', 'PayPal']);
  assert.equal(categorized.transactions[8].category, 'Pharmacy');
  assert.equal(categorized.transactions[8].group, 'Health');
  assert.equal(categorized.transactions[1].category, 'Needs review');
  assert.equal(categorized.transactions.length, bank.length);
  const walletReport = await (await request(`/api/workspace/${earlierWallet}/month?month=2026-10`)).json();
  const walletPurchase = summarize(walletReport).transactions[0];
  assert.equal(walletPurchase.party, 'YouTube Premium');
  assert.equal(walletPurchase.category, 'Streaming & music');
  assert.equal(walletReport[0][4].paypal.description, 'YouTube Premium monthly membership | General Payment');
  assert.equal(JSON.stringify(walletReport).includes(share), false);
  assert.equal((await request(`/api/workspace/${earlierWallet}/month?month=2026-10`, undefined, guestSession)).status, 400);
  const trend = summarizeTrend([month], new Map([[month, categorized]]));
  assert.deepEqual(trend.legend, ['Health', 'Entertainment']);
  const sheet = Buffer.from(await new Blob(workbook([[month, before]])).arrayBuffer()).toString('utf8');
  assert.match(sheet, /YouTube Premium/);
  assert.match(sheet, /Streaming &amp; music/);
  assert.match(sheet, /Pharmacy/);
  const parallel = await Promise.all([review(1, candidate), review(2, candidate)]);
  assert.deepEqual(parallel.map(result => result.status).sort(), [200, 400]);
  const confirmedIndex = parallel[0].ok ? 1 : 2;
  const remainingIndex = confirmedIndex === 1 ? 2 : 1;
  const after = await breakdown();
  const confirmed = after.rows.find(item => item.index === confirmedIndex);
  assert.equal(confirmed.match.merchant, 'KFC');
  assert.equal(confirmed.reviewed, true);
  const updatedRows = await (await request(`/api/month${query}`)).json();
  assert.equal(summarize(updatedRows).transactions[confirmedIndex].category, 'Bars & cafés');
  assert.deepEqual(after.rows.find(item => item.index === remainingIndex).candidates.map(item => item.merchant), ['MERCADONA']);
  assert.equal((await review(remainingIndex, null)).status, 200);
  assert.equal((await breakdown()).rows.find(item => item.index === remainingIndex).reviewed, true);
  assert.equal((await review(confirmedIndex, 'reset')).status, 200);
  assert.equal((await review(remainingIndex, 'reset')).status, 200);
  assert.equal((await breakdown()).rows.find(item => item.index === 1).candidates.length, 2);

  const transfer = await request('/api/transfer-review', {month, revision, index: 7, decision: true});
  assert.equal(transfer.status, 200);
  assert.equal((await breakdown()).rows.some(item => item.index === 7), false);
  assert.equal((await request('/api/transfer-review', {month, revision, index: 7, decision: null})).status, 200);
  const bankRows = await (await request(`/api/month${query}`)).json();
  assert.deepEqual(bankRows, before);
  assert.equal(summarize(bankRows).total, bank.reduce((total, [, entry]) => total - entry[1], 0));

  const september = '2026-09';
  const septemberWallet = await account('September PayPal', 'PayPal', september, [
    ['ref:weekend-payment', ['2026-09-24', -2999, 'Google', '']],
    ['ref:other-google-charge', ['2026-09-27', -199, 'Google Payment Ireland Ltd.', 'General Payment']],
  ]);
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(september,
    await seal(ownerKey, `month:${september}`, [debit(0, '2026-09-28', 2999), debit(1, '2026-09-29', 199)])).run();
  const septemberQuery = `?month=${september}`;
  const readSeptember = async prefix => (await request(`${prefix}/month${septemberQuery}`)).json();
  const beforeNaming = summarize(await readSeptember('/api'));
  assert.equal(beforeNaming.transactions[0].party, 'Google');
  assert.deepEqual(beforeNaming.needsReview.map(row => row.cents), [-2999, -199]);
  const septemberReview = await (await request(`/api/paypal-breakdown${septemberQuery}`)).json();
  assert.equal(septemberReview.rows[0].method, 'amount-date');
  const saveName = (receiptToken, receiptName = 'YouTube Premium', session = ownerSession) =>
    request('/api/paypal-review', {month: september, revision, index: 0, choice: 'receipt', receiptToken, receiptName}, session);
  const receiptToken = septemberReview.rows[0].match.receiptToken;
  assert.equal((await saveName('0'.repeat(64))).status, 400);
  assert.equal((await saveName(receiptToken, 'YouTube Premium', guestSession)).status, 400);
  assert.equal((await saveName(receiptToken)).status, 200);
  assert.equal((await saveName(receiptToken, 'stale edit')).status, 400);
  const namedBank = await readSeptember('/api');
  const namedWallet = await readSeptember(`/api/workspace/${septemberWallet}`);
  for (const records of [namedBank, namedWallet]) {
    const report = summarize(records);
    assert.deepEqual(report.needsReview.map(row => row.cents), [-199]);
    assert.deepEqual(report.groups, [{name: 'Entertainment', cents: 2999, categories: [{name: 'Streaming & music', cents: 2999}]}]);
    assert.equal(report.transactions[0].party, 'YouTube Premium');
    assert.match(Buffer.from(await new Blob(workbook([[september, records]])).arrayBuffer()).toString('utf8'), /YouTube Premium/);
  }

  const monthEntries = async (targetMonth, walletDebits) => {
    const scope = `workspace:${septemberWallet}`;
    const walletKey = await vaultKey(env, scope);
    const bankEntries = walletDebits.map(([id, [date, cents]]) => [`ref:bank-${id}`, [date, cents, 'PayPal', 'PayPal charges']]);
    for (const [slot, key, entries] of [[targetMonth, ownerKey, bankEntries], [`${scope}:${targetMonth}`, walletKey, walletDebits]])
      await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(slot, await seal(key, `month:${slot}`, entries)).run();
  };
  const google = (date, amount = 2999, note = '') => [`ref:google-${date}`, [date, -amount, 'Google', note]];
  await monthEntries('2026-07', [google('2026-07-24')]);
  await monthEntries('2026-08', [google('2026-08-24', 2599)]);
  await monthEntries('2027-01', [google('2027-01-26', 2999, 'Pago automático')]);
  await monthEntries('2027-02', [google('2027-02-28')]);
  await monthEntries('2027-03', [google('2027-03-04'), google('2027-03-24')]);
  await monthEntries('2027-04', [google('2027-04-24', 2999, 'Google Workspace')]);
  const receiptReview = async targetMonth => (await (await request(`/api/paypal-breakdown?month=${targetMonth}`)).json()).rows[0].match;
  const saveRecurring = (targetMonth, {receiptToken}, receiptName, rememberMonthly) => request('/api/paypal-review',
    {month: targetMonth, revision, index: 0, choice: 'receipt', receiptToken, receiptName, rememberMonthly});
  const januaryMatch = await receiptReview('2027-01');
  assert.equal(januaryMatch.merchant, 'Google');
  const anchor = await receiptReview(september);
  assert.equal((await saveRecurring(september, anchor, 'YouTube Premium', true)).status, 200);
  assert.equal((await receiptReview(september)).rememberMonthly, true);
  const monthReport = async (prefix, targetMonth) => summarize(await (await request(`${prefix}/month?month=${targetMonth}`)).json());
  for (const targetMonth of ['2026-07', '2027-01']) {
    for (const prefix of ['/api', `/api/workspace/${septemberWallet}`]) {
      const {transactions, needsReview} = await monthReport(prefix, targetMonth);
      assert.deepEqual(needsReview, []);
      assert.deepEqual(transactions.map(({party, category}) => [party, category]), [['YouTube Premium', 'Streaming & music']]);
    }
  }
  for (const targetMonth of ['2026-08', '2027-02', '2027-03']) {
    const {transactions} = await monthReport('/api', targetMonth);
    assert.ok(transactions.every(row => row.category === 'Needs review'), targetMonth);
  }
  assert.equal((await monthReport('/api', '2027-04')).transactions[0].party, 'Google');
  assert.equal((await saveRecurring('2027-01', januaryMatch, '', false)).status, 400);
  const inherited = await receiptReview('2027-01');
  assert.equal(inherited.monthlyName, 'YouTube Premium');
  assert.equal((await saveRecurring('2027-01', inherited, '', false)).status, 200);
  assert.equal((await monthReport('/api', '2027-01')).needsReview.length, 1);
  assert.equal((await saveRecurring(september, await receiptReview(september), 'YouTube Premium', false)).status, 200);
  assert.equal((await monthReport('/api', '2026-07')).needsReview.length, 1);
  assert.equal((await monthReport('/api', september)).transactions[0].category, 'Streaming & music');
});

test('spending groups keep meal subscriptions and fuel distinct and flag uncertain debits for review', () => {
  const date = '2026-11-18';
  const report = summarize([
    [date, -5500, 'WETACA', 'Monthly meals'],
    [date, -2300, 'Mercadona', ''],
    [date, -6000, 'Estación de servicio Repsol', ''],
    [date, -90000, '', 'Traspaso entre cuentas propias'],
    [date, -70000, '', 'TRASPASO A CUENTA NÓMINA'],
    [date, -7000, '', 'Transferencia emitida', {internal: true}],
    [date, -3600, 'School', 'Transferencia emitida'],
    [date, -1200, 'Consultant', 'Traspaso interno', {decision: false}],
    [date, -2900, 'Private recipient', 'Payment', {decision: true}],
  ]);
  assert.equal(report.total, 18_600);
  assert.equal(report.internalTotal, 169_900);
  assert.equal(report.possibleTotal, 3600);
  assert.deepEqual(report.transactions[0].tags, ['Food', 'Subscription', 'Delivery']);
  assert.equal(report.transactions[0].category, 'Meal subscriptions');
  assert.equal(report.transactions[1].category, 'Groceries');
  assert.equal(report.transactions[2].category, 'Gas');
  assert.equal(report.transactions[6].kind, 'spending');
  assert.equal(report.transactions[7].kind, 'spending');
  assert.equal(report.transactions[8].kind, 'internal');
  assert.equal(report.reviewTotal, 4800);
  assert.equal(report.categorizedTotal, 13_800);
  assert.ok(report.groups.every(group => group.name !== 'Needs review'));
});

test('spending catalog recognizes Catalan descriptions across the original spending groups', () => {
  const examples = [
    ['Pagament via PayPal', 'Needs review'],
    ['Bizum enviat', 'Bizum'],
    ['Impost sobre vehicles', 'Taxes'],
    ['Taverna del barri', 'Bars & cafés'],
    ['Subscripció de plats preparats', 'Meal subscriptions'],
    ['Botiga d’alimentació del barri', 'Groceries'],
    ['Menjar per emportar', 'Takeaway & delivery'],
    ['Menú del dia', 'Bars & cafés'],
    ['Recàrrega de vehicle elèctric', 'EV charging'],
    ['Benzina 95', 'Gas'],
    ['Aparcament zona blava', 'Parking & tolls'],
    ['Canvi de pneumàtics', 'Vehicle maintenance'],
    ['Bitllet d’autobús', 'Public transport'],
    ['Servei de VTC', 'Taxi & rideshare'],
    ['Quota de música en línia', 'Streaming & music'],
    ['OPENAI *CHATGPT SUBSCR', 'AI services'],
    ['Xbox Game Pass', 'Gaming subscriptions'],
    ['Quota del gimnàs', 'Gyms & fitness'],
    ['Autoescola del Barri', 'Driving schools'],
    ['Instruments musicals', 'Musical instruments'],
    ['Fira de la Música', 'Events, fairs & festivals'],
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
    ['Suplements esportius', 'Sports nutrition'],
    ['Components per a PC', 'Computer parts & hardware'],
    ['Article de Wallapop', 'Wallapop'],
    ['Botiga multipreu', 'General merchandise'],
    ['Entrades cinemes', 'Cinema'],
    ['Alimentació', 'Other food & drink'],
    ['Fons d’inversió', 'Brokerage & funds'],
    ['Aportació al pla de pensions', 'Pensions'],
    ['Compra de criptomonedes', 'Crypto investments'],
    ['Rebut de l’assegurança de la llar', 'Home insurance'],
  ];
  const result = summarize(examples.map(([label]) => ['2026-11-18', -100, '', label]));
  for (const [index, [label, expected]] of examples.entries()) assert.equal(result.transactions[index].category, expected, label);
});

test('merchant aliases distinguish overlapping Catalan labels, rentals and Amazon descriptors', () => {
  const examples = [
    ['CONSUM', '', 'Groceries'], ['', 'COMPRA TARGETA CONSUM 0356', 'Groceries'],
    ['Ametller Origen', '', 'Groceries'], ['Caprabo', '', 'Groceries'], ['Condis', '', 'Groceries'],
    ['Plusfresc', '', 'Groceries'], ['Bon Àrea', '', 'Groceries'], ['Sorli', '', 'Groceries'],
    ['Benzinera', '', 'Gas'], ['Petrolis', '', 'Gas'], ['PETROLIS INDEPENDENTS', '', 'Gas'], ['PETRO7', '', 'Gas'],
    ['EsclatOil', '', 'Gas'], ['BonpreuEsclat Mobilitat', '', 'Gas'],
    ['E.S. ESCLAT', '', 'Gas'], ['Compra tarjeta E.S. Sant Jordi', '', 'Gas'],
    ['Operació amb targeta', 'Barcelona ES | Pagament amb targeta E. S. La Ronda', 'Gas'],
    ['Comercio local', 'COMPRA TARJETA ES', 'Needs review'], ['E-S Digital', 'Barcelona ES', 'Needs review'],
    ['BonpreuEsclat Energia', '', 'Electricity & gas'], ['Bonpreu Esclat', '', 'Groceries'],
    ['Mobilitat', '', 'Public transport'], ['T-MOBILITAT', 'Metro', 'Public transport'], ['Rodalies', '', 'Public transport'],
    ['Mobilitat taxi', '', 'Taxi & rideshare'], ['AMZ*PRIME', '', 'Amazon'], ['Amazon.es', '', 'Amazon'],
    ['AMZN Mktp ES', '', 'Amazon'], ['AMAZONMKTPLACE PMTS', '', 'Amazon'],
    ['Amazon Pay', '', 'Needs review'], ['Amazonia', '', 'Bars & cafés'],
    ['', 'Alquiler noviembre', 'Rent'], ['', 'Arrendament de l’habitatge', 'Rent'],
    ['', 'Lloguer d’una furgoneta', 'Needs review'], ['', 'Alquiler de coche', 'Needs review'],
    ['EL REY DEL BOCATA BCN', 'Compra en restaurante', 'Bars & cafés'], ['Quimet & Quimet', '', 'Bars & cafés'],
    ['', 'TPV Frankfurt Hessen Sant Cugat', 'Bars & cafés'], ['La Flama Bellvitge', '', 'Bars & cafés'],
    ['Botanics Badalona', '', 'Bars & cafés'], ['Donzella de la Costa', '', 'Bars & cafés'],
    ['HEYMEI', '', 'Bars & cafés'], ['', 'TPV HEY-MEI BCN CAFETERIA', 'Bars & cafés'],
    ['HEYMEIWORKS', '', 'Needs review'],
    ['APARTHOTEL RODELLAR', '', 'Stays & accommodation'], ['', 'TPV APARTAHOTEL RODELLAR', 'Stays & accommodation'],
    ['APARTHOTELRODELLAR', '', 'Stays & accommodation'], ['VALLE DE RODELLAR', '', 'Stays & accommodation'],
    ['APARTHOTEL RODELLAR', 'CAFETERIA', 'Stays & accommodation'],
    ['Turris', '', 'Bakeries'], ['Desigual', '', 'Clothing & footwear'], ['Cottet', '', 'Opticians'],
    ['FesMés', '', 'Home & DIY'], ['Abacus', '', 'Books & stationery'], ['Wala', '', 'Sports & outdoors'],
    ['Druni', '', 'Beauty & personal care'], ['Kiwoko', '', 'Pet supplies'], ['Media Markt', '', 'Electronics & appliances'],
  ];
  const result = summarize(examples.map(([party, note]) => ['2026-11-18', -100, party, note]));
  for (const [index, [party, note, expected]] of examples.entries())
    assert.equal(result.transactions[index].category, expected, [party, note].filter(Boolean).join(' — '));
  assert.deepEqual(result.transactions.find(row => row.party === 'AMZ*PRIME').tags, ['Online shopping', 'Subscription']);
  const moved = summarize([
    ['2026-11-18', -100, '', 'Traspàs entre comptes propis'],
    ['2026-11-18', -200, '', 'Traspàs al compte d’estalvi'],
    ['2026-11-18', -300, '', 'Transferència emesa a un proveïdor'],
  ]);
  assert.equal(moved.internalTotal, 300);
  assert.equal(moved.possibleTotal, 300);
  assert.equal(transferEvidence({bank_transaction_code: {description: 'Transferència emesa'}}, true)?.transfer, true);
});

test('dotted E.S. identifies gas stations anywhere on a charge while preserving bank codes and saved categories', () => {
  const date = '2026-12-01';
  const report = summarize([
    [date, -5000, '', 'COMPRA CON TARJETA EN E.S. SANT JORDI'],
    [date, -2000, 'TPV*E.S.MONTORNÈS', ''],
    [date, -4000, 'CAFETERÍA E. S. LA RONDA', 'Barcelona ES'],
    [date, -3000, 'Sant Jordi', 'PAGAMENT A E.S'],
    [date, -2500, 'SUPERMERCAT', 'COMPRA ABONOS E.S. COSTA'],
    [date, -1000, 'Tienda local', 'BARCELONA ES'],
    [date, -1000, 'Entidad E.S.A.', ''],
    [date, -1000, 'Factura', 'Consum de gas'],
    [date, -1000, 'PAYPAL * E.S. SANT JORDI', ''],
    [date, -5000, 'Cargo revisado', '', {category: 'Fuel'}],
    [date, -1000, 'E.S. La Ronda', '', {category: 'Bars'}],
  ]);
  assert.deepEqual(report.transactions.map(row => row.category), [
    'Gas', 'Gas', 'Gas', 'Gas', 'Gas', 'Needs review', 'Needs review', 'Electricity & gas', 'Gas', 'Gas', 'Bars & cafés',
  ]);
  assert.equal(report.transactions.at(-2).manualCategory, 'Gas');
  assert.deepEqual(report.groups.find(group => group.name === 'Transport').categories, [{name: 'Gas', cents: 22_500}]);
});

test('the bundled directory classifies local merchant names and the new shopping, sports and event labels', () => {
  const categories = new Set(DEFAULT_RULES.map(rule => rule.category));
  const allNames = Object.values(directoryData).flat();
  assert.ok(allNames.length >= 150_000);
  assert.ok(directoryData.Insurance.length >= 200);
  assert.equal(new Set(allNames).size, allNames.length);
  assert.ok(Object.keys(directoryData).every(category => categories.has(category)));
  assert.ok(directoryData['Gyms & fitness'].length >= 400);
  assert.equal(findMerchantCategory('', 'COMPRA TARGETA PA ARTESÀ MACXIPA BCN 1234'), 'Bakeries');
  assert.equal(findMerchantCategory('La Tagliatella', ''), 'Bars & cafés');
  assert.equal(findMerchantCategory('BodyLab Fitness Barcelona', ''), 'Gyms & fitness');
  assert.equal(findMerchantCategory('', 'COMPRA TARGETA HEYMEI BCN 4321'), 'Bars & cafés');
  assert.equal(findMerchantCategory('', 'TPV BODYLABFITNESSBARCELONA 1234'), 'Gyms & fitness');
  assert.equal(findMerchantCategory('Tienda local', 'Transferencia emitida'), undefined);

  const examples = [
    ['SHARMA CLIMBING', 'Gyms & fitness'], ['DAYDAYGO', 'Groceries'], ['Supermercado del barrio', 'Groceries'],
    ['AISHANG SUSHI RESTAURANT BAR', 'Bars & cafés'], ['PIZZAMARKET', 'Takeaway & delivery'],
    ['Compra en café Estació', 'Bars & cafés'], ['Autoescuela Zona F', 'Driving schools'],
    ['Alfasoni', 'Musical instruments'], ['Fira Barcelona', 'Events, fairs & festivals'],
    ['Primavera Sound', 'Events, fairs & festivals'], ['Ticketmaster', 'Events, fairs & festivals'],
    ['Feria', 'Events, fairs & festivals'], ['Hotel Fira', 'Stays & accommodation'],
    ['Hotel Mirador', 'Stays & accommodation'], ['Aparthotel Esplugues', 'Stays & accommodation'],
    ['Camping Gavà', 'Stays & accommodation'], ['PAYPAL * SHARMA CLIMBING', 'Gyms & fitness'],
  ];
  const report = summarize(examples.map(([label]) => ['2026-12-01', -100, '', label]));
  for (const [index, [label, expected]] of examples.entries()) assert.equal(report.transactions[index].category, expected, label);
  assert.deepEqual(report.transactions[0].tags, ['Fitness']);
  const saved = summarize([['2026-12-01', -100, 'Revised charge', '', {category: 'Gym memberships'}]]);
  assert.equal(saved.transactions[0].manualCategory, 'Gyms & fitness');
});

test('known subscription products share a tag in transactions and Excel while keeping their spending categories', async () => {
  const examples = [
    ['OPENAI *CHATGPT SUBSCR', 'AI services'], ['ChatGPT Plus', 'AI services'],
    ['Subscripció ChatGPT Pro', 'AI services'],
    ['MSFT * MICROSOFT 365', 'Software & cloud'], ['GOOGLE *GOOGLE ONE', 'Cloud storage'],
    ['Apple iCloud+', 'Cloud storage'], ['ADOBE CREATIVE CLOUD', 'Software & cloud'],
    ['GitHub Copilot Pro+', 'AI services'], ['YouTube Premium', 'Streaming & music'],
    ['NINTENDO SWITCH ONLINE', 'Gaming subscriptions'], ['Cuota de gimnasio', 'Gyms & fitness'],
    ['Wetaca', 'Meal subscriptions'], ['AMZ*PRIME', 'Amazon'], ['Spotify', 'Streaming & music'], ['PAYPAL *CHATGPT SUBSCR', 'AI services'],
  ];
  const others = [
    ['OPENAI *API', 'AI services'], ['OPENAI', 'AI services'], ['APPLE.COM/BILL', 'Needs review'],
    ['MICROSOFT STORE', 'Needs review'], ['Google Play', 'Needs review'], ['AMZN Mktp ES', 'Amazon'],
    ['Hotel con gimnasio', 'Stays & accommodation'],
    ['Consulta ChatGPT Plusvalía', 'Needs review'],
  ];
  const date = '2026-11-18';
  const records = [...examples, ...others].map(([label]) => [date, -100, '', label]);
  const report = summarize(records);
  for (const [index, [label, expected]] of [...examples, ...others].entries()) {
    const row = report.transactions[index];
    assert.equal(row.category, expected, label);
    assert.equal(row.tags.includes('Subscription'), index < examples.length, label);
  }
  const workbookData = Buffer.from(await new Blob(workbook([['2026-11', records]])).arrayBuffer()).toString('utf8');
  assert.match(workbookData, /<x:t xml:space="preserve">Subscription<\/x:t>/);
});

test('statement variants recognize the requested merchants, food services, supplements and hardware', () => {
  const examples = [
    ['EST. SERV. SANT JORDI', 'Gas'], ['Est. servicio Can Puig', 'Gas'], ['Estació Servei Puig', 'Gas'],
    ['EST. DE SERVEI MONTORNÈS', 'Gas'], ['ESTSERV 1234', 'Gas'], ['ES CATALUNYA', 'Needs review'],
    ['SUPERMERCAT CHARTER', 'Groceries'], ['Corporació Alimentària Guissona', 'Groceries'],
    ['TPV HORCHATAS BCN', 'Bars & cafés'], ['BAR BON-PROFIT GAVÀ', 'Bars & cafés'],
    ['SUMUP*CASANANCY', 'Bars & cafés'], ['LA RAMBLETA', 'Bars & cafés'], ['BAZARORIENTAL', 'General merchandise'],
    ['ZEEMAN 410', 'Clothing & footwear'], ['RÀPID-REGIDOR', 'Clothing & footwear'],
    ['GUARAMASCUN', 'Sports & outdoors'], ['MOOBYCINEMAS', 'Cinema'], ['WALLA*POP ENVÍOS', 'Wallapop'],
    ['TPV MACXIPA BCN', 'Bakeries'], ['FOOD', 'Other food & drink'],
    ['HSNSTORE COM', 'Sports nutrition'], ['H.S.N. SPORTS NUTRITION', 'Sports nutrition'], ['MY PROTEIN ES', 'Sports nutrition'],
    ['PC COMPONENTES ES', 'Computer parts & hardware'], ['COOL-MOD', 'Computer parts & hardware'],
    ['NEO BYTE', 'Computer parts & hardware'], ['LIFEINFORMATICA', 'Computer parts & hardware'],
    ['TAPPER SHOP', 'Meal subscriptions'], ['SIN-SARTEN', 'Meal subscriptions'], ['WETACA', 'Meal subscriptions'],
    ['KNOWEATS', 'Meal subscriptions'], ['VERITAS KOOKIT', 'Meal subscriptions'], ['HELLO FRESH', 'Meal subscriptions'],
    ['BENDITOTUPPER', 'Meal subscriptions'], ['FITNESSPOWERFOOD', 'Meal subscriptions'], ['EATSANA', 'Meal subscriptions'],
    ['PHOSH FOOD', 'Meal subscriptions'], ['COMEDIDA', 'Meal subscriptions'], ['MENUDIET', 'Takeaway & delivery'],
    ['NO COCINO MÁS', 'Takeaway & delivery'],
    ['TEMPUS FUGIT STA. COLOMA ES', 'Bars & cafés'],
    ['RECIBO LINEADIRECTA 28591', 'Insurance'], ['MAPFRE VIDA', 'Life insurance'],
    ['SEGURO HOGAR', 'Home insurance'], ['RECIBO D.K.V. SALUD', 'Health & dental insurance'], ['BARKIBU', 'Pet insurance'],
    ['ARAG DEFENSA JURIDICA', 'Legal protection insurance'], ['EUROP ASSISTANCE SEGURO DE VIAJE', 'Travel insurance'],
    ['RECIBO ZURICH ES 32981', 'Insurance'], ['SANITAS', 'Health & dental insurance'], ['OCASO', 'Insurance'],
    ['BAR ZURICH BCN', 'Bars & cafés'],
  ];
  const {transactions} = summarize(examples.map(([label]) => ['2026-12-01', -100, '', label]));
  for (const [index, [label, expected]] of examples.entries()) assert.equal(transactions[index].category, expected, label);
  assert.ok(transactions.filter(row => row.group === 'Food & drink').every(row => row.tags.includes('Food')));
  assert.ok(transactions.filter(row => row.category === 'Meal subscriptions').every(row => row.tags.includes('Subscription')));
});

test('uncertain transfers take precedence over merchant and travel names until reviewed', () => {
  const date = '2026-05-04';
  const report = summarize([
    [date, -6400, '', 'Traspaso emitido a German'],
    [date, -5000, 'Hotel Mirador', 'Traspaso emitido a German', {internal: true, transfer: true}],
    [date, -7300, 'Aparthotel Valle de Rodellar', 'Transferencia emitida', {transfer: true}],
    [date, -1500, 'Hotel Valencia', 'Traspaso emitido', {internal: true}],
    [date, -2100, 'Hotel Valencia', 'COMPRA TARJETA'],
    [date, -3600, 'Hotel Valencia', 'Transferencia emitida', {decision: false}],
    [date, -4000, 'Hotel Valencia', 'Traspaso emitido a German', {decision: true}],
    [date, -4400, 'Hotel Valencia', 'Traspaso emitido a German', {category: 'Rent'}],
    [date, -700, '', 'Traspaso entre cuentas propias'],
  ]);
  assert.deepEqual(report.needsReview.map(item => item.index), [0, 1, 2, 3]);
  assert.equal(report.possibleTotal, 20_200);
  assert.equal(report.reviewTotal, 20_200);
  assert.equal(report.internalTotal, 4700);
  assert.equal(report.groups.find(group => group.name === 'Travel').cents, 5700);
  assert.equal(report.transactions[7].category, 'Rent');
});

test('investments show bank cash flows separately from spending, review and internal transfers', () => {
  const date = '2026-12-01';
  const report = summarize([
    [date, -22000, 'DEGIRO', 'Transferencia emitida', {transfer: true}],
    [date, 4000, 'Interactive Brokers', 'Transferencia recibida'],
    [date, -6000, 'Manual contribution', '', {category: 'Pensions'}],
    [date, -10000, '', 'Traspaso entre cuentas propias', {internal: true}],
    [date, -700, 'Mercadona', ''],
  ]);
  assert.equal(report.invested, 28000);
  assert.equal(report.returned, 4000);
  assert.deepEqual(report.investments.map(row => row.category), ['Brokerage & funds', 'Brokerage & funds', 'Pensions']);
  assert.equal(report.internalTotal, 10000);
  assert.equal(report.total, 700);
  assert.deepEqual(report.needsReview, []);
});

test('outgoing transfer memos identify investments and preserve ownership and review decisions', () => {
  const date = '2026-12-01';
  const cases = [
    ['', 'Transferencia emitida a beneficiario Inversión diciembre', undefined, 'Investment transfers'],
    ['', 'Investment', {transfer: true}, 'Investment transfers'],
    ['', 'Transferència emesa | Inversió desembre', undefined, 'Investment transfers'],
    ['', 'Traspaso emitido a beneficiario | INVERS.', undefined, 'Investment transfers'],
    ['', 'Transfer sent | INVESTMEN', undefined, 'Investment transfers'],
    ['', 'Transfer sent | INVER', undefined, 'Investment transfers'],
    ['', 'Transfer sent | INV.', undefined, 'Investment transfers'],
    ['', 'Transferencia emitida | Inversiones', undefined, 'Investment transfers'],
    ['', 'Transferència emesa | Inversions', undefined, 'Investment transfers'],
    ['', 'Transfer sent | Investing', undefined, 'Investment transfers'],
    ['', 'Transferència emesa | Invertir', undefined, 'Investment transfers'],
    ['', 'Traspaso emitido | Fondo de inversión', undefined, 'Brokerage & funds'],
    ['DEGIRO', 'Transferencia emitida | Inversión', undefined, 'Brokerage & funds'],
    ['', 'Transferencia emitida | Inversión | Aportación al plan de pensiones', undefined, 'Pensions'],
    ['', 'Traspaso entre mis cuentas propias | Inversión diciembre', undefined, 'Internal transfer'],
    ['', 'Transferència entre comptes propis | Inversió', undefined, 'Internal transfer'],
    ['', 'Transferencia emitida | Investment', {internal: true, transfer: true}, 'Internal transfer'],
    ['', 'Traspaso emitido | Inversión', {decision: true}, 'Internal transfer'],
    ['', 'Traspaso emitido | Inversión', {internal: true, transfer: true}, 'Needs review'],
    ['', 'Traspaso emitido | Inversión', {internal: true, transfer: true, decision: false}, 'Investment transfers'],
    ['', 'Transferencia emitida | Inversión', {category: 'Rent'}, 'Rent'],
    ['Inversiones Faro', 'Transferencia emitida', undefined, 'Needs review'],
    ['', 'Transfer sent | Invoice INV 12345', undefined, 'Needs review'],
    ['', 'Transfer sent | Investigation', undefined, 'Needs review'],
    ['Mercadona', 'Compra tarjeta | Inversión', undefined, 'Groceries'],
    ['', 'Transfer sent | Investment', {transfer: true}, 'Credit or zero', 500],
  ];
  const report = summarize(cases.map(([party, note, evidence, , cents = -100]) =>
    [date, cents, party, note, evidence]));
  for (const [index, [party, note, , category]] of cases.entries())
    assert.equal(report.transactions[index].category, category, `${party} / ${note}`);
  assert.equal(report.investments.length, 15);
  assert.equal(report.invested, 1500);
  assert.equal(report.internalTotal, 400);
  assert.equal(report.reviewTotal, 400);
});

test('PayPal purchases use their spending category and incoming or internal transfers do not inflate totals', () => {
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
  ]);
  assert.deepEqual(report.transactions.map(row => [row.category, row.kind]), [
    ['Bars & cafés', 'spending'], ['Needs review', 'spending'], ['Bars & cafés', 'spending'],
    ['Taxes', 'spending'], ['Taxes', 'credit'], ['Clothing & footwear', 'spending'], ['PayPal', 'credit'],
    ['Bizum', 'spending'], ['Bizum', 'credit'], ['Internal transfer', 'internal'],
  ]);
  assert.equal(report.total, 16300);
  assert.deepEqual(report.groups.find(group => group.name === 'Payment services')?.categories,
    [{name: 'Bizum', cents: 3000}]);
});

test('monthly trend follows Madrid months and separates missing history from zero spending', () => {
  const now = new Date('2026-11-30T23:15:00Z');
  const months = lastTwelveMonths(now);
  assert.equal(months.length, 12);
  assert.equal(months[0], '2026-01');
  assert.equal(months.at(-1), '2026-12');
  const reports = new Map([
    ['2026-10', summarize([['2026-10-12', 900, '', 'Bizum rebut']])],
    ['2026-11', summarize([
      ['2026-11-18', -5000, '', 'Traspàs entre comptes propis'],
      ['2026-11-18', -2000, 'Wetaca', ''],
      ['2026-11-18', -3000, '', 'Benzina'],
    ])],
    ['2026-12', summarize([['2026-12-01', -900, '', 'Benzina']])],
  ]);
  const trend = summarizeTrend(months, reports, {}, now);
  assert.equal(trend.points[0].groups, null);
  assert.equal(trend.points.at(-2).cash, 5000);
  assert.equal(trend.points.at(-2).groups.map(group => group.cents).reduce((sum, cents) => sum + cents), 5000);
  assert.deepEqual(trend.points.at(-3).groups, []);
  assert.equal(trend.points.at(-1).cash, 900);
  assert.deepEqual(trend.legend, ['Transport', 'Food & drink']);
  assert.equal(trend.average, 2500);
  assert.equal(trend.monthCount, 2);
  const food = summarizeTrend(months, reports, {group: 'Food & drink'}, now);
  assert.deepEqual(food.legend, ['Meal subscriptions']);
  assert.equal(food.points.at(-2).cash, 2000);
  assert.equal(food.average, 1000);
  const gas = summarizeTrend(months, reports, {group: 'Transport', category: 'Gas'}, now);
  assert.equal(gas.average, 1500);
  assert.deepEqual(gas.legend, ['Gas']);
  assert.equal(summarizeTrend(months, new Map(), {}, now).average, null);
  const currentOnly = summarizeTrend(months, new Map([['2026-12', reports.get('2026-12')]]), {}, now);
  assert.equal(currentOnly.average, null);
  assert.equal(currentOnly.monthCount, 0);
  assert.equal(currentOnly.points.at(-1).cash, 900);
  const inNovember = summarizeTrend(months.slice(0, -1), reports, {}, new Date('2026-11-30T22:59:59Z'));
  assert.equal(inNovember.average, 0);
  assert.equal(inNovember.monthCount, 1);
  const excluded = summarizeTrend(months, reports, {excluded: ['Gas']}, now);
  assert.equal(excluded.points.at(-2).cash, 2000);
  assert.equal(excluded.points.at(-1).cash, 0);
  assert.equal(excluded.average, 1000);
  assert.deepEqual(excluded.totals.get('Transport'), {cents: 0, excludedCents: 3900});
  const filtered = summarizeTrend(months, reports, {group: 'Food & drink', excluded: ['Meal subscriptions']}, now);
  assert.deepEqual(filtered.legend, ['Meal subscriptions']);
  assert.deepEqual(filtered.totals.get('Meal subscriptions'), {cents: 0, excludedCents: 2000});
  assert.equal(filtered.average, 0);
});

test('Bizum review lists eligible earlier, later and near-amount credits while reserving exact automatic matches', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const month = '2026-09';
  const revision = '2026-10-04T00:00:00.000Z';
  const entries = [
    ['a', ['2026-09-10', -1200, 'Mercadona', 'Card purchase']],
    ['b', ['2026-09-10', 1200, 'Friend', 'Bizum recibido']],
    ['c', ['2026-09-29', -1800, 'Mercadona', 'Card purchase']],
    ['d', ['2026-09-30', -1800, 'Lidl', 'Card purchase']],
    ['e', ['2026-09-10', 1800, 'Someone', 'Bizum recibido']],
    ['f', ['2026-09-10', -2200, '', 'Transferencia emitida']],
    ['g', ['2026-09-10', 2200, 'Friend', 'Bizum recibido']],
    ['h', ['2026-09-12', -5000, 'Mercadona', 'Card purchase']],
    ['i', ['2026-09-12', 5000, 'Someone', 'Bank transfer']],
    ['k', ['2026-09-15', -4200, 'Mercadona', 'Card purchase']],
    ['l', ['2026-09-15', -4200, 'Lidl', 'Card purchase']],
    ['m', ['2026-09-15', 4200, 'Another friend', 'Bizum recibido']],
    ['near-exact', ['2026-09-10', -1400, 'Shop', 'Card purchase']],
    ['pharmacy', ['2026-09-20', -3400, 'Farmacia Central', 'Card purchase']],
    ['lower-limit', ['2026-09-20', 3100, 'Pharmacy friend', 'Bizum recibido']],
    ['upper-limit', ['2026-09-23', 3700, 'Shopping friend', 'Bizum recibido']],
    ['too-low', ['2026-09-21', 3099, 'Friend', 'Bizum recibido']],
    ['too-high', ['2026-09-21', 3701, 'Friend', 'Bizum recibido']],
    ['too-late', ['2026-09-28', 3400, 'Friend', 'Bizum recibido']],
    ['earlier', ['2026-09-13', 3500, 'Early repayment', 'Bizum recibido']],
    ['too-early', ['2026-09-12', 3400, 'Friend', 'Bizum recibido']],
    ['month-boundary', ['2026-09-01', -5800, 'Amazon', 'Card purchase']],
  ];
  const previous = [['previous-month', ['2026-08-25', 5800, 'Early repayment', 'Bizum recibido']]];
  const next = [['j', ['2026-10-02', 1800, 'Friend', 'Repayment', {bizum: true}]]];
  for (const [slot, rows] of [['2026-08', previous], [month, entries], ['2026-10', next]])
    await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(slot, await seal(key, `month:${slot}`, rows)).run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(revision).run();
  const session = token();
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires) VALUES (?, ?, ?)')
    .bind(hash(session).toString('hex'), token(), Date.now() + 60_000).run();
  const cookie = `${sessionName}=${session}`;
  const read = async () => {
    const response = await Worker.fetch(new Request(`${origin}/api/month?month=${month}`, {headers: {cookie}}), env);
    assert.equal(response.status, 200);
    return response.json();
  };
  const review = (index, token, action, changes) => Worker.fetch(new Request(`${origin}/api/bizum-review`, {
    method: 'POST', headers: {cookie, origin}, body: JSON.stringify({month, revision, index, token, action, ...changes}),
  }), env);
  let report = summarize(await read());
  const automatic = report.transactions[0].reimbursement;
  assert.equal(report.transactions[0].kind, 'reimbursed');
  assert.equal(automatic.automatic, true);
  assert.equal(report.transactions[4].kind, 'credit');
  assert.equal(report.transactions[5].reimbursement, undefined);
  assert.equal(report.transactions[7].reimbursement, undefined);
  assert.equal(report.transactions[9].reimbursement.matched, undefined);
  assert.equal(report.transactions[10].reimbursement.candidates[0].label, 'Another friend');
  assert.equal(report.transactions[12].reimbursement, undefined);
  const pharmacy = report.transactions[13];
  assert.equal(pharmacy.kind, 'spending');
  assert.equal(pharmacy.reimbursement.matched, undefined);
  assert.deepEqual(pharmacy.reimbursement.candidates.map(({cents, label}) => [cents, label]),
    [[3500, 'Early repayment'], [3100, 'Pharmacy friend'], [3700, 'Shopping friend']]);
  assert.equal(report.transactions[21].reimbursement.matched, undefined);
  assert.deepEqual(report.transactions[21].reimbursement.candidates.map(({date}) => date), ['2026-08-25']);
  const [candidate] = report.transactions[2].reimbursement.candidates;
  assert.equal(candidate.date, '2026-10-02');
  assert.equal(candidate.label, 'Friend');
  assert.equal(report.transactions[3].reimbursement.candidates[0].token, candidate.token);
  assert.equal((await review(2, candidate.token, 'confirm', {revision: 'stale'})).status, 400);
  assert.equal((await review(2, candidate.token, 'confirm')).status, 200);
  assert.equal((await review(3, candidate.token, 'confirm')).status, 400);
  const rows = await read();
  const updated = summarize(rows);
  assert.equal(updated.total, report.total - 1800);
  assert.equal(updated.transactions[2].kind, 'reimbursed');
  assert.match(Buffer.from(await new Blob(workbook([[month, rows]])).arrayBuffer()).toString('utf8'), /Bizum reimbursement/);
  assert.equal((await review(0, automatic.matched.token, 'undo')).status, 200);
  report = summarize(await read());
  assert.equal(report.transactions[0].reimbursement, undefined);
  assert.equal(report.total, updated.total + 1200);
  const [, near] = pharmacy.reimbursement.candidates;
  assert.equal((await review(13, near.token, 'confirm')).status, 200);
  const confirmed = summarize(await read());
  assert.equal(confirmed.transactions[13].reimbursement.matched.cents, 3100);
  assert.equal(confirmed.total, report.total - 3400);
  assert.equal((await review(13, near.token, 'undo')).status, 200);
  const undone = summarize(await read());
  assert.equal(undone.total, report.total);
  assert.deepEqual(undone.transactions[13].reimbursement.candidates.map(({cents}) => cents), [3500, 3700]);
});

test('charge review moves a categorized transfer into monthly spending and preserves it across refreshes', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const today = new Date();
  const date = new Date(today.getTime() - 40 * 86_400_000).toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  const revision = new Date(today.getTime() - 86_400_000).toISOString();
  const archived = [['ref:legacy', [date, -2649, '', 'Transferencia emitida', {iban: 'LEGACY_COUNTERPARTY'}]],
    ['ref:credit', [date, 50, '', 'Refund']]];
  await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)')
    .bind(month, await seal(key, `month:${month}`, archived)).run();
  await DB.prepare('UPDATE sync_state SET last_sync = ? WHERE id = 1').bind(revision).run();
  await writeVault(DB, key, 'connection', {account: 'test', uid: 'uid', expires: '9998-12-31T23:59:59Z'});
  const session = token();
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires) VALUES (?, ?, ?)')
    .bind(hash(session).toString('hex'), token(), Date.now() + 60_000).run();
  const cookie = `${sessionName}=${session}`;
  const post = (path, body, requestOrigin = origin) => Worker.fetch(new Request(origin + path, {method: 'POST',
    headers: {cookie, origin: requestOrigin}, body: JSON.stringify(body)}), env);
  const getMonth = async () => (await Worker.fetch(new Request(`${origin}/api/month?month=${month}`, {headers: {cookie}}), env)).json();
  const target = {month, revision, index: 0};
  const change = {...target, category: 'Groceries'};
  assert.equal((await post('/api/own-accounts', {})).status, 404);
  assert.equal((await post('/api/rules', [])).status, 404);
  assert.equal((await post('/api/category-review', change, 'https://other.invalid')).status, 403);
  assert.equal((await Worker.fetch(new Request(`${origin}/api/category-review`, {method: 'POST',
    headers: {origin}, body: JSON.stringify(change)}), env)).status, 403);
  for (const invalid of [{revision: 'stale'}, {category: 'Other'}, {index: 1}, {index: 2}])
    assert.equal((await post('/api/category-review', {...change, ...invalid})).status, 400);
  assert.ok(!JSON.stringify(await getMonth()).includes('LEGACY_COUNTERPARTY'));
  assert.equal((await post('/api/category-review', change)).status, 200);
  assert.equal(summarize(await getMonth()).transactions[0].category, 'Groceries');
  assert.equal((await post('/api/transfer-review', {...target, decision: true})).status, 200);
  const excluded = summarize(await getMonth());
  assert.equal(excluded.internalTotal, 2649);
  assert.equal(excluded.total, 0);
  assert.equal(excluded.transactions[0].manualCategory, undefined);
  assert.equal((await post('/api/category-review', {...target, category: 'Rent'})).status, 200);
  const categorizedRows = await getMonth();
  const categorized = summarize(categorizedRows);
  assert.equal(categorized.total, 2649);
  assert.equal(categorized.internalTotal, 0);
  assert.equal(categorized.needsReview.length, 0);
  assert.equal(categorized.transactions[0].manualCategory, 'Rent');
  assert.deepEqual(categorized.groups, [{name: 'Housing & bills', cents: 2649,
    categories: [{name: 'Rent', cents: 2649}]}]);
  const trend = summarizeTrend([month], new Map([[month, categorized]]), {group: 'Housing & bills'}, today);
  assert.deepEqual(trend.totals.get('Rent'), {cents: 2649, excludedCents: 0});
  const exportText = Buffer.from(await new Blob(workbook([[month, categorizedRows]])).arrayBuffer()).toString('utf8');
  assert.match(exportText, />Rent<\/x:t>[^]*?<x:v>26\.49<\/x:v>/);

  const providerRow = row(date, {remittance_information: ['Transferencia emitida'], entry_reference: 'legacy',
    bank_transaction_code: {description: 'Transferència emesa'}, note: 'Lloguer'});
  const factory = async () => ({check: async () => {}, pages: async function* (_uid, from) {
    assert.ok(from <= date);
    yield [providerRow];
  }});
  await sync(env, key, null, factory, {refreshHistory: true});
  const refreshed = await getMonth();
  assert.equal(refreshed[0][4].decision, true);
  assert.equal(refreshed[0][4].category, 'Rent');
  assert.equal(refreshed[0][4].transferConcept, 'Lloguer');
  assert.equal(summarize(refreshed).total, 2649);
  const latest = (await DB.prepare('SELECT last_sync FROM sync_state WHERE id = 1').first()).last_sync;
  assert.equal((await post('/api/category-review', {...target, revision: latest, category: null})).status, 200);
  assert.equal(summarize(await getMonth()).internalTotal, 2649);
  assert.equal((await post('/api/transfer-review', {...target, revision: latest, decision: false})).status, 200);
  const report = summarize(await getMonth());
  assert.equal(report.reviewTotal, 2649);
  assert.equal(report.transactions[0].decision, false);

  assert.equal((await post('/api/category-review', {...change, revision: latest})).status, 200);
  const correctedDate = new Date(Date.parse(`${month}-01`) - 86_400_000).toISOString().slice(0, 10);
  const correctedMonth = correctedDate.slice(0, 7);
  await sync(env, key, null, async () => ({check: async () => {}, pages: async function* () {
    yield [{...providerRow, booking_date: correctedDate}];
  }}), {refreshHistory: true});
  const moved = await Worker.fetch(new Request(`${origin}/api/month?month=${correctedMonth}`, {headers: {cookie}}), env);
  assert.equal(summarize(await moved.json()).transactions[0].category, 'Groceries');
});

test('older history is opt-in and requests a bounded window without dropping previously imported rows', async () => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const earlier = days => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const old = earlier(180);
  const date = earlier(1);
  const connection = {account: 'test', uid: 'uid', expires: '9998-12-31T23:59:59Z'};
  await writeVault(DB, key, 'connection', connection);
  const calls = [];
  const factory = async () => ({check: async () => {}, pages: async function* (_uid, from, until) {
    calls.push({from, until});
    yield [row(old, {entry_reference: 'older'})];
    if (calls.length === 1) yield [row(date, {entry_reference: 'current'})];
  }});
  await assert.rejects(sync(env, key, null, factory, {extendedHistory: true}), /Approve older history/);
  assert.equal(calls.length, 0);
  await sync(env, key, null, factory);
  assert.deepEqual(calls[0], {from: earlier(90), until: null});
  await writeVault(DB, key, 'connection', {...connection, extendedHistory: true});
  const result = await sync(env, key, null, factory, {extendedHistory: true});
  assert.deepEqual(calls[1], {from: earlier(365), until: null});
  assert.ok(result.message.includes(old));
  const months = await DB.prepare('SELECT month FROM months ORDER BY month').all();
  assert.deepEqual(months.results.map(item => item.month), [old.slice(0, 7), date.slice(0, 7)]);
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

test('all twelve archived months use current names in charts, review counts and Excel without a sync', async t => {
  const {env, DB} = fixture();
  const key = await vaultKey(env);
  const signedInToken = token();
  await DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires) VALUES (?, ?, ?)')
    .bind(hash(signedInToken).toString('hex'), token(), Date.now() + 60_000).run();
  const headers = {cookie: `${sessionName}=${signedInToken}`};
  const read = async path => {
    const response = await Worker.fetch(new Request(origin + path, {headers}), env);
    assert.equal(response.status, 200);
    return response.json();
  };
  t.mock.method(globalThis, 'fetch', () => assert.fail('Reading archived months must never request the bank'));
  const months = lastTwelveMonths(new Date('2026-03-19T13:00:00Z'));
  const archives = new Map();
  for (const month of months) {
    const source = [
      ['kfc', [`${month}-01`, -1050, '', 'COMPRA TARJETA | KFC0874 BCN ES']],
      ['xurreria', [`${month}-02`, -475, 'XURRERIA', 'PAGAMENT AMB TARGETA']],
      ['elha', [`${month}-03`, -2900, 'ELHA DEPILACIÓ', '']],
      ['barrabes', [`${month}-04`, -4500, '', 'BARRABÉS SKI MONTAÑA S.L.U.']],
      ['manual', [`${month}-05`, -245, 'KFC', 'Previous review', {category: 'Groceries'}]],
      ['internal', [`${month}-06`, -180000, '', 'Traspàs entre comptes propis']],
    ];
    const payload = await seal(key, `month:${month}`, source);
    archives.set(month, new Uint8Array(payload));
    await DB.prepare('INSERT INTO months (month, payload) VALUES (?, ?)').bind(month, payload).run();
  }
  const status = await read('/api/status');
  assert.equal(status.expires, null);
  assert.deepEqual(status.months, months.toReversed());

  const sheets = [];
  const reports = new Map();
  for (const month of months) {
    const records = await read(`/api/month?month=${month}`);
    const report = summarize(records);
    assert.deepEqual(report.transactions.map(row => row.category), [
      'Bars & cafés', 'Bars & cafés', 'Beauty & personal care', 'Sports & outdoors', 'Groceries', 'Internal transfer',
    ]);
    assert.deepEqual(report.needsReview, []);
    assert.equal(report.internalTotal, 180000);
    assert.deepEqual(spendingSegments(report, {group: 'Food & drink'}), [
      {name: 'Bars & cafés', cents: 1525, excludedCents: 0}, {name: 'Groceries', cents: 245, excludedCents: 0},
    ]);
    sheets.push([month, records]);
    reports.set(month, report);
    const saved = await DB.prepare('SELECT payload FROM months WHERE month = ?').bind(month).first();
    assert.deepEqual(saved.payload, archives.get(month));
  }
  const trend = summarizeTrend(months, reports, {group: 'Food & drink', category: 'Bars & cafés'});
  assert.equal(trend.monthCount, 12);
  assert.equal(trend.average, 1525);
  assert.ok(trend.points.every(point => point.cash === 1525));
  const raw = Buffer.from(await new Blob(workbook(sheets)).arrayBuffer()).toString('utf8');
  const worksheets = Array.from(raw.matchAll(/<x:worksheet[\s\S]*?<\/x:worksheet>/g), match => match[0]);
  assert.equal(worksheets.length, 2);
  for (const sheet of worksheets) {
    assert.match(sheet, /Bars &amp; cafés/);
    assert.match(sheet, /Beauty &amp; personal care/);
    assert.match(sheet, /Sports &amp; outdoors/);
    assert.doesNotMatch(sheet, /Needs review/);
  }
  assert.match(worksheets.find(sheet => sheet.includes('BARRABÉS')) ?? '', /Internal transfer/);
});

test('Excel stores formula-like descriptions as literal text', async () => {
  const description = '=HYPERLINK("https://example.test") & <bank>';
  const parts = workbook([['2026-12', [['2026-12-01', -100, 'Merchant', description]]]], '2026-12-01T00:00:00Z');
  const raw = Buffer.from(await new Blob(parts).arrayBuffer());
  assert.equal(raw.readUInt32LE(0), 0x04034b50);
  const text = raw.toString('utf8');
  assert.match(text, /t="inlineStr"><x:is><x:t xml:space="preserve">=HYPERLINK/);
  assert.match(text, /&amp; &lt;bank&gt;/);
  assert.match(text, /Needs review/);
  assert.doesNotMatch(text, /<x:f[ >]/);
});
