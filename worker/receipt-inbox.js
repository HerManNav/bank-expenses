import { digest } from './auth.js';
import { AppError, readVault, vaultKey, vaultWrite } from './vault.js';
import { workspace } from './workspace.js';
import { gmailForwardingCode, importedPaypalReceipt, parseReceiptMail } from '../public/receipt-content.js';
import { importedInsuranceReceipt } from '../public/insurance-receipt.js';

const inboxKey = 'receipt-inbox';
const receiptPrefix = 'purchase-receipts:';
const gmailHistoryKey = 'gmail-receipt-history';
const gmailHistoryVersion = 3;
const encoder = new TextEncoder();
const emailId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const routeName = async address => `receipt-route:${await digest(address)}`;

export function receiptDomain(env) {
  const domain = env.RESEND_RECEIPT_DOMAIN?.toLowerCase().trim();
  return domain && /^[a-z0-9][a-z0-9-]{0,62}\.resend\.app$/.test(domain) &&
    /^re_[A-Za-z0-9_-]+$/.test(env.RESEND_API_KEY ?? '') && /^whsec_[A-Za-z0-9+/]+={0,2}$/.test(env.RESEND_WEBHOOK_SECRET ?? '')
    ? domain : '';
}

function inboxView(env, inbox) {
  const domain = receiptDomain(env);
  const address = domain && inbox?.address?.endsWith(`@${domain}`) ? inbox.address : null;
  return {available: Boolean(domain), address, lastReceipt: inbox?.lastReceipt ?? null,
    gmailCode: address && inbox?.gmailCode?.expires > Date.now() ? inbox.gmailCode.value : null};
}

export async function receiptInbox(env, primary) {
  return inboxView(env, await primary.read(inboxKey));
}

export function setReceiptInbox(env, primary, userId, enabled) {
  const domain = receiptDomain(env);
  if (enabled && !domain) throw new AppError('Receipt forwarding is waiting for the app’s receiving address.');
  return primary.lease(async () => {
    const inbox = await primary.read(inboxKey, {});
    const existing = inboxView(env, inbox);
    if (enabled && existing.address) return existing;
    const address = enabled ? `receipts-${crypto.getRandomValues(new Uint8Array(24)).toHex()}@${domain}` : null;
    const updated = {address, lastReceipt: inbox.lastReceipt};
    const writes = [await primary.put(inboxKey, updated)];
    if (inbox.address) writes.push(env.DB.prepare('DELETE FROM vault WHERE name = ?').bind(await routeName(inbox.address)));
    if (address) writes.push(await vaultWrite(env.DB, await vaultKey(env), await routeName(address), {userId}));
    await env.DB.batch(writes);
    return inboxView(env, updated);
  });
}

export async function readPurchaseReceipts(primary, month) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - 1);
  const from = date.toISOString().slice(0, 7);
  date.setUTCMonth(date.getUTCMonth() + 2);
  const to = date.toISOString().slice(0, 7);
  return (await primary.readSeries(receiptPrefix, from, to)).flat();
}

function saveReceipt(records, receipt, verified = false) {
  const sameSource = records.filter(saved => saved.source === receipt.source);
  const exact = sameSource.filter(saved => saved.reference === receipt.reference &&
    (receipt.source === 'PayPal' || saved.merchant === receipt.merchant));
  // An order-only receipt can become a transaction receipt. Different transaction IDs can share an order.
  const matches = exact.length || receipt.source !== 'PayPal' ? exact : sameSource.filter(saved =>
    (!saved.orderReference && saved.reference === receipt.orderReference) ||
    (!receipt.orderReference && saved.orderReference === receipt.reference));
  if (matches.length > 1) return false;
  if (!matches.length) {
    if (records.length >= 500) return false;
    records.push(receipt);
    return true;
  }
  const [saved] = matches;
  if (saved.merchant !== receipt.merchant || saved.cents !== receipt.cents || saved.date !== receipt.date) return false;
  const canEnrich = !receipt.exactOnly || saved.exactOnly;
  const item = !canEnrich ? saved.item : verified && saved.imported ? receipt.item || saved.item : saved.item || receipt.item;
  const reference = canEnrich && saved.reference === receipt.orderReference ? receipt.reference : saved.reference;
  const orderReference = [saved.orderReference, canEnrich ? receipt.orderReference : undefined].find(ref => ref && ref !== reference);
  const invoiceReference = saved.invoiceReference ?? (canEnrich ? receipt.invoiceReference : undefined);
  const purchaseDate = saved.purchaseDate ?? (canEnrich ? receipt.purchaseDate : undefined);
  const updated = {...saved, reference, item, ...(orderReference ? {orderReference} : {}),
    ...(invoiceReference ? {invoiceReference} : {}), ...(purchaseDate ? {purchaseDate} : {})};
  if (verified) delete updated.imported;
  if (verified || receipt.imported && !receipt.exactOnly) delete updated.exactOnly;
  if (JSON.stringify(updated) === JSON.stringify(saved)) return false;
  records[records.indexOf(saved)] = updated;
  return true;
}

export function importPurchaseReceipts(env, primary, input) {
  if (!Array.isArray(input) || !input.length || input.length > 250)
    throw new AppError('Gmail returned too many receipts in a single batch.');
  const receipts = input.map(value => value?.source === 'Insurance' ? importedInsuranceReceipt(value) : importedPaypalReceipt(value));
  if (receipts.some(receipt => !receipt)) throw new AppError('Some receipt details were invalid. No receipts were saved.');
  return primary.lease(async () => {
    const writes = [];
    let imported = 0;
    for (const [month, batch] of Map.groupBy(receipts, receipt => receipt.date.slice(0, 7))) {
      const name = receiptPrefix + month;
      const saved = await primary.read(name, []);
      let changed = 0;
      for (const receipt of batch) changed += Number(saveReceipt(saved, {...receipt, imported: true}));
      if (changed) writes.push(await primary.put(name, saved));
      imported += changed;
    }
    if (writes.length) await env.DB.batch(writes);
    return {imported};
  });
}

export function gmailClientId(env, owner) {
  const clientId = env.GMAIL_OAUTH_CLIENT_ID ?? (owner ? env.GMAIL_OAUTH_TEST_CLIENT_ID : undefined);
  return /^\d{6,24}-[a-z0-9-]{8,100}\.apps\.googleusercontent\.com$/.test(clientId ?? '') ? clientId : null;
}

export async function gmailHistoryStatus(env, primary) {
  const clientId = gmailClientId(env, primary.owner);
  const saved = clientId ? await primary.read(gmailHistoryKey, null) : null;
  const previousParser = saved?.status === 'complete' && saved.version !== gmailHistoryVersion;
  return {clientId, state: previousParser ? null : saved};
}

export function finishGmailHistory(primary, input) {
  const completed = input?.action === 'complete';
  if (!completed && input?.action !== 'skip') throw new AppError('Choose whether to import Gmail receipts.');
  const count = key => Number.isSafeInteger(input[key]) && input[key] >= 0 && input[key] <= 100_000;
  if (completed && (!count('matched') || !count('oversized'))) throw new AppError('Gmail returned an invalid receipt count.');
  return primary.lease(async () => {
    const previous = await primary.read(gmailHistoryKey);
    if (!completed && previous?.status === 'complete' && previous.version === gmailHistoryVersion) return previous;
    const result = completed ? {status: 'complete', matched: input.matched, oversized: input.oversized, version: gmailHistoryVersion}
      : {status: 'skipped'};
    await primary.write(gmailHistoryKey, result);
    return result;
  });
}

async function boundedBody(message, limit) {
  if (!message.body || Number(message.headers.get('content-length')) > limit) return null;
  const reader = message.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  let size = 0;
  let text = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > limit) return null;
      text += decoder.decode(value, {stream: true});
    }
  } catch { return null; }
  finally { await reader.cancel().catch(() => {}); }
}

async function verifiedEvent(request, secret) {
  const id = request.headers.get('svix-id') ?? '';
  const timestamp = request.headers.get('svix-timestamp') ?? '';
  const signature = request.headers.get('svix-signature') ?? '';
  if (!/^[\w-]{1,128}$/.test(id) || !/^\d{10}$/.test(timestamp) || signature.length > 512 ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return null;
  const body = await boundedBody(request, 32_768);
  if (body === null) return null;
  try {
    const raw = Uint8Array.fromBase64(secret.slice(6));
    if (raw.length < 24) return null;
    const key = await crypto.subtle.importKey('raw', raw, {name: 'HMAC', hash: 'SHA-256'}, false, ['verify']);
    const signed = encoder.encode(`${id}.${timestamp}.${body}`);
    for (const candidate of signature.split(' ')) {
      if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(candidate)) continue;
      if (await crypto.subtle.verify('HMAC', key, Uint8Array.fromBase64(candidate.slice(3)), signed)) return JSON.parse(body);
    }
  } catch { return null; }
  return null;
}

function receiptRecipient(domain, ...lists) {
  const addresses = new Set(lists.flatMap(list => Array.isArray(list) ? list : [])
    .filter(address => typeof address === 'string').map(address => address.trim().toLowerCase())
    .filter(address => address.endsWith(`@${domain}`) && /^receipts-[a-f0-9]{48}$/.test(address.slice(0, -(domain.length + 1)))));
  return addresses.size === 1 ? addresses.values().next().value : null;
}

async function saveIncoming(env, address, mail) {
  const route = await readVault(env.DB, await vaultKey(env), await routeName(address));
  if (!route) return;
  const primary = workspace(env.DB, await vaultKey(env, route.userId), route.userId);
  const gmailCode = gmailForwardingCode(mail);
  const receipt = gmailCode ? null : parseReceiptMail(mail);
  if (!gmailCode && !receipt) return;
  await primary.lease(async () => {
    const inbox = await primary.read(inboxKey);
    if (inbox?.address !== address) return;
    if (gmailCode) {
      await primary.write(inboxKey, {...inbox, gmailCode: {value: gmailCode, expires: Date.now() + 1_800_000}});
      return;
    }
    const bucket = receiptPrefix + receipt.date.slice(0, 7);
    const records = await primary.read(bucket, []);
    if (!saveReceipt(records, receipt, true)) return;
    await env.DB.batch([await primary.put(bucket, records),
      await primary.put(inboxKey, {address, lastReceipt: new Date().toISOString()})]);
  });
}

export async function receiveResendEmail(request, env) {
  const domain = receiptDomain(env);
  if (!domain) return {status: 404};
  const event = await verifiedEvent(request, env.RESEND_WEBHOOK_SECRET);
  if (!event) return {status: 401};
  if (event.type !== 'email.received' || !emailId.test(event.data?.email_id ?? '')) return {status: 204};
  const id = event.data.email_id;
  let step = 'prepare a request for';
  try {
    const upstream = new Request(`https://api.resend.com/emails/receiving/${id}?html_format=cid`, {
      headers: {authorization: `Bearer ${env.RESEND_API_KEY}`}, redirect: 'manual', signal: AbortSignal.timeout(6000),
    });
    step = 'retrieve';
    const response = await fetch(upstream);
    if (response.status === 404) return {status: 204};
    if (!response.ok) return {status: 503, detail: `Resend receiving API returned HTTP ${response.status}.`};
    step = 'decode';
    const data = await boundedBody(response, 262_144);
    if (data === null) return {status: 204};
    const mail = JSON.parse(data);
    const authentication = mail.authentication;
    const authenticated = authentication?.dmarc === 'pass' || authentication?.dmarc === 'gray' && authentication.dkim === 'pass';
    if (mail.id !== id || !authenticated) return {status: 204};
    const address = receiptRecipient(domain, event.data.to, event.data.received_for, mail.to, mail.received_for);
    if (!address) return {status: 204};
    const date = Object.entries(mail.headers ?? {}).find(([name]) => name.toLowerCase() === 'date')?.[1];
    step = 'store';
    await saveIncoming(env, address, {...mail, date, receivedAt: mail.created_at});
    return {status: 204};
  } catch { return {status: 503, detail: `Receipt processing could not ${step} the message.`}; }
}
