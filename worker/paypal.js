import { isPaypalBank, isPaypalCharge, normalized, transferLabel } from '../public/transaction-text.js';
import { digest } from './auth.js';
import { transferDecisions } from './transfers.js';
import { AppError, vaultKey } from './vault.js';
import { assignmentWorkspaces, workspace } from './workspace.js';
import { readPurchaseReceipts } from './receipt-inbox.js';
import { collectReceiptReferences, matchEmailReceipts } from './receipt-matches.js';

const dayMs = 86_400_000;
const allowedDays = 7;
const automaticPostingDays = 3;
const reviewKey = month => `paypal-review:${month}`;
export const paypalMonthlyRules = 'paypal-monthly-purchases';
const funding = /^(?:bank deposit|bank transfer|card funding|currency conversion|general currency conversion|paypal balance|saldo de paypal|recarga(?: de saldo)?|retirada|conversion de divisas|conversio de divises|transferencia bancaria|transferencia al banco|deposito bancario|add funds|withdrawal)(?:\b|$)/;
const genericPurchase = /^(?:(?:general |express checkout )?payment|purchase|compra(?: tarjeta)?|pagament|pago|bank transaction)(?: |$)/;
const genericMemo = /^(?:(?:general |automatic |recurring |express checkout )?payment|purchase|(?:pago|pagament|compra)(?: automatic[oa])?|direct debit|domiciliacion(?: bancaria)?)$/;
const referenceToken = /^[A-Z0-9][A-Z0-9_-]{7,63}$/;
const referenceLabel = /\b(?:reference(?: id)?|referencia(?: bancaria)?|ref|transaction id|id de transacci[oó]n?)\s*[:#]?\s*([A-Z0-9][A-Z0-9_-]{7,63})\b/gi;
const paypalId = /\b(?=[A-Z0-9]{17}\b)(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{17}\b/g;

const isPaypalDebit = ([, cents, party, description, flags]) =>
  cents < 0 && (!flags?.category || flags.category === 'PayPal') && isPaypalCharge(party, description);

function references(values, text) {
  const labeled = [...text.matchAll(referenceLabel)].map(match => match[1]);
  return [...new Set([...values, ...labeled, ...(text.toUpperCase().match(paypalId) ?? [])]
    .filter(value => typeof value === 'string').map(value => value.trim().toUpperCase())
    .filter(value => referenceToken.test(value) && /\d/.test(value) && !/^(?:0+|NOTPROVIDED|UNDEFINED)$/.test(value)))].slice(0, 8);
}

export function paypalReferences(row, record, wallet) {
  if (!wallet && !isPaypalDebit(record)) return [];
  return references([row.reference_number, row.end_to_end_id, row.bank_reference_id,
    wallet ? row.entry_reference : undefined], record[3]);
}

function merchantPayment(record, emailReceipt) {
  const [date, cents, party, description, flags] = record;
  const overview = flags?.paypalOverview;
  const remittance = [...new Set([...(overview?.text ?? []), ...description.split(' | '), flags?.paypalNote].filter(Boolean))];
  if (cents >= 0 || flags?.internal || transferLabel(party, description) ||
      remittance.some(part => funding.test(normalized(part)))) return null;
  const merchant = [overview?.merchant, party, emailReceipt?.merchant, ...remittance].filter(Boolean).map(value =>
    value.trim().replace(/^pay\s?pal\s*\*\s*/i, '')
      .replace(/^(?:(?:payment|paid|purchase) (?:to|for|from)|(?:pago|pagament|compra) (?:a|al|de|por|per|en))\s+|^(?:merchant|comercio|comerç|beneficiario|beneficiari)\s*:\s*/i, '')).find(value => {
    const text = normalized(value);
    return text && !isPaypalBank(text) && !funding.test(text) && !genericPurchase.test(text) &&
      !(referenceToken.test(value) && /\d/.test(value));
  });
  const receiptName = flags?.paypalReceiptName;
  const note = remittance.filter(part => part !== merchant).join(' | ').slice(0, 1024);
  if (!merchant) return null;
  const merchantKey = normalized(merchant);
  const memo = note.split(' | ').map(normalized).filter(text => text && text !== merchantKey && !genericMemo.test(text));
  const merchantAndAmount = JSON.stringify([merchantKey, -cents]);
  return {date, cents: -cents, merchant: receiptName || merchant, description: note, receiptName, merchantAndAmount,
    monthlyKey: memo.length ? undefined : merchantAndAmount,
    monthlyExcluded: flags?.paypalMonthlyExcluded};
}

function walletPurchases(entries, rules, emailMatches = new Map()) {
  const purchases = new Map();
  for (const [id, record] of entries) {
    const purchase = merchantPayment(record, emailMatches.get(id));
    if (purchase) purchases.set(id, purchase);
  }
  if (!rules.length) return purchases;
  const byKey = Map.groupBy(purchases.values(), payment => payment.merchantAndAmount);
  const rulesByKey = Map.groupBy(rules, rule => rule.key);
  const anchors = new Set(rules.map(rule => rule.entryId));
  for (const [id, payment] of purchases) {
    payment.rememberMonthly = anchors.has(id);
    if (payment.receiptName || payment.monthlyExcluded || !payment.monthlyKey || byKey.get(payment.monthlyKey).length !== 1) continue;
    const dayOfMonth = Number(payment.date.slice(-2));
    const monthEnd = new Date(Date.parse(`${payment.date.slice(0, 7)}-01`) + 32 * dayMs);
    monthEnd.setUTCDate(0);
    const names = new Set((rulesByKey.get(payment.monthlyKey) ?? []).filter(rule =>
      Math.abs(dayOfMonth - Math.min(rule.day, monthEnd.getUTCDate())) <= 3).map(rule => rule.name));
    if (names.size === 1) payment.monthlyName = payment.merchant = names.values().next().value;
  }
  return purchases;
}

function purchaseLabels(payment, emailReceipt) {
  if (!emailReceipt?.description || payment.receiptName) return {merchant: payment.merchant, description: payment.description};
  return {merchant: emailReceipt.merchant, description: emailReceipt.description};
}

function purchaseEvidence(payment, emailReceipt) {
  const labels = purchaseLabels(payment, emailReceipt);
  if (labels.merchant === payment.merchant && labels.description === payment.description) return labels;
  return {...labels, provider: {merchant: payment.merchant, description: payment.description}};
}

export function paypalWalletReceipts(entries, rules, emailMatches) {
  return new Map([...walletPurchases(entries, rules, emailMatches)].map(([id, payment]) => [id, purchaseEvidence(payment, emailMatches.get(id))]));
}

function monthWindow(month) {
  const date = new Date(`${month}-01T00:00:00Z`);
  const preceding = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
  const following = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  return [preceding.toISOString().slice(0, 7), month, following.toISOString().slice(0, 7)];
}

const identity = (accountId, entryId) => JSON.stringify([accountId, entryId]);
const day = date => Date.parse(date) / dayMs;
const distance = (charge, payment) => Math.abs(charge.day - payment.day);
const sharesReference = (charge, payment) => charge.refs.some(ref => payment.refs.includes(ref));

function postedWithinBusinessDays(paymentDay, chargeDay) {
  if (paymentDay > chargeDay) return false;
  let weekdays = 0;
  for (let date = paymentDay + 1; date <= chargeDay; date++) {
    const weekday = new Date(date * dayMs).getUTCDay();
    if (weekday !== 0 && weekday !== 6) weekdays++;
  }
  return weekdays <= automaticPostingDays;
}

async function loadAccounts(env, primary, slots, from, to, wallet = false) {
  return Promise.all(slots.map(async slot => {
    const scope = `workspace:${slot.id}`;
    const source = slot.id ? workspace(env.DB, await vaultKey(env, scope), scope) : primary;
    const [months, rules] = await Promise.all([source.readRange(from, to), wallet ? source.read(paypalMonthlyRules, []) : []]);
    return {slot, source, months, rules};
  }));
}

function candidatesFor(charge, indexByAmount, indexByReference) {
  const candidates = new Set(indexByAmount.get(charge.cents) ?? []);
  for (const reference of charge.refs)
    for (const payment of indexByReference.get(reference) ?? []) candidates.add(payment);
  return [...candidates].filter(payment => distance(charge, payment) <= allowedDays)
    .sort((a, b) => Number(sharesReference(charge, b)) - Number(sharesReference(charge, a)) ||
      distance(charge, a) - distance(charge, b) || a.merchant.localeCompare(b.merchant));
}

async function matchingContext(env, primary, userId, store, month, revision, snapshot, suppliedReceipts) {
  const current = snapshot ?? await store.snapshot(month);
  if (revision !== undefined && current.last_sync !== revision)
    throw new AppError('The month changed. Reload it before reviewing PayPal payments.');
  const entries = current.payload ? await store.decode(month, current.payload) : [];
  const count = entries.filter(([, record]) => isPaypalDebit(record)).length;
  if (!count) return {source: false, synced: false, count, rows: []};
  const slots = await assignmentWorkspaces(env, primary, userId);
  const walletSlots = slots.filter(slot => isPaypalBank(slot.connection?.bank));
  const bankSlots = slots.filter(slot => !isPaypalBank(slot.connection?.bank));
  if (!walletSlots.length || !bankSlots.some(slot => slot.id === store.accountId))
    return {source: false, synced: false, count, rows: []};

  const months = monthWindow(month);
  const [walletAccounts, bankAccounts, reviews, receipts] = await Promise.all([
    loadAccounts(env, primary, walletSlots, months[0], months.at(-1), true),
    loadAccounts(env, primary, bankSlots.filter(slot => slot.id === store.accountId || slot.connection),
      months[0], months.at(-1)),
    Promise.all(months.map(async key => [key, new Map(await primary.read(reviewKey(key), []))])),
    suppliedReceipts ?? readPurchaseReceipts(primary, month),
  ]);
  const reviewsByMonth = new Map(reviews);
  const reviewed = new Map(reviews.flatMap(([key, decisions]) =>
    [...decisions].map(([id, choice]) => [id, {month: key, choice}])));
  const paymentById = new Map();
  for (const {slot, source, months: archive, rules} of walletAccounts) {
    const emailMatches = matchEmailReceipts(archive.values().flatMap(rows => rows.entries()), receipts, walletSlots.length === 1);
    for (const rows of archive.values()) for (const [id, purchase] of walletPurchases(rows, rules, emailMatches)) {
      const record = rows.get(id);
      const flags = record[4];
      const emailReceipt = emailMatches.get(id);
      const refs = [...new Set([...references([...(flags?.paypalReferences ?? []), ...(flags?.paypalOverview?.references ?? []),
        id.startsWith('ref:') ? id.slice(4) : ''], record[3]), ...(flags?.receiptReferences ?? []),
        ...collectReceiptReferences({}, record[3]), ...(emailReceipt?.references ?? [])])];
      const paymentId = identity(slot.id, id);
      paymentById.set(paymentId, {...purchase, id: paymentId, day: day(purchase.date), refs, source, entryId: id,
        emailReceipt});
    }
  }
  const payments = [...paymentById.values()];
  const indexByAmount = Map.groupBy(payments, payment => payment.cents);
  const indexByReference = new Map();
  for (const payment of payments) for (const ref of payment.refs) {
    if (!indexByReference.has(ref)) indexByReference.set(ref, []);
    indexByReference.get(ref).push(payment);
  }
  const charges = new Map();
  const exactOwners = new Map();
  const candidateOwners = new Map();
  const claimed = new Set([...reviewed.values()].map(item => item.choice).filter(Boolean));
  const relevantMonths = bankAccounts.flatMap(({slot, source, months: archive}) => {
    if (slot.id === store.accountId) archive.set(month, new Map(entries));
    return [...archive].map(([key, records]) =>
      ({key, slot, source, debits: [...records].filter(([, record]) => isPaypalDebit(record))})).filter(item => item.debits.length);
  });
  const transfers = await Promise.all(relevantMonths.map(({source, key}) => transferDecisions(source, key)));
  for (const [index, {slot, debits}] of relevantMonths.entries()) {
    for (const [entryId, [date, cents, party, description, flags]] of debits) {
      if (transfers[index][entryId] ?? (Boolean(flags?.internal) || transferLabel(party, description))) continue;
      const id = identity(slot.id, entryId);
      const charge = {day: day(date), cents: -cents, refs: [...new Set([
        ...references(flags?.paypalReferences ?? [], description), ...(flags?.receiptReferences ?? []), ...collectReceiptReferences({}, description),
      ])]};
      const candidates = reviewed.has(id) ? [] : candidatesFor(charge, indexByAmount, indexByReference)
        .filter(payment => !claimed.has(payment.id));
      const exact = candidates.filter(payment => sharesReference(charge, payment));
      for (const payment of exact) exactOwners.set(payment.id, (exactOwners.get(payment.id) ?? 0) + 1);
      for (const payment of candidates) candidateOwners.set(payment.id, (candidateOwners.get(payment.id) ?? 0) + 1);
      charges.set(id, {...charge, candidates, exact});
    }
  }
  const automatic = new Map();
  for (const [id, {exact, cents}] of charges) {
    const payment = exact[0];
    if (exact.length === 1 && payment.cents === cents && exactOwners.get(payment.id) === 1) {
      automatic.set(id, {payment, method: 'reference'});
      claimed.add(payment.id);
    }
  }
  for (const [id, {candidates, exact, day: chargeDay}] of charges) {
    if (exact.length || candidates.length !== 1) continue;
    const [payment] = candidates;
    if (claimed.has(payment.id) || candidateOwners.get(payment.id) !== 1 ||
        !postedWithinBusinessDays(payment.day, chargeDay)) continue;
    automatic.set(id, {payment, method: 'amount-date'});
    claimed.add(payment.id);
  }
  const rows = [];
  for (const [index, [entryId]] of entries.entries()) {
    const id = identity(store.accountId, entryId);
    const charge = charges.get(id);
    if (!charge) continue;
    const decision = reviewed.get(id);
    const saved = decision?.choice ? paymentById.get(decision.choice) : undefined;
    const inferred = automatic.get(id);
    const match = decision ? saved : inferred?.payment;
    const candidates = decision || match ? [] : charge.candidates.filter(payment => !claimed.has(payment.id)).slice(0, 8);
    rows.push({index, id, decision, match, method: decision ? 'confirmed' : inferred?.method, candidates});
  }
  return {source: true, synced: walletSlots.some(slot => slot.history), count: rows.length, rows, reviewsByMonth};
}

const details = payment => ({...purchaseLabels(payment, payment.emailReceipt), date: payment.date, cents: payment.cents,
  receiptName: payment.receiptName});
const candidateToken = payment => digest(JSON.stringify([payment.id, payment.date, payment.cents, payment.merchant, payment.description,
  payment.receiptName, Boolean(payment.rememberMonthly), payment.monthlyName]));

async function saveReceiptName(payment, {receiptToken, receiptName, rememberMonthly}, primary, primaryToken) {
  const changed = () => new AppError('The PayPal match changed. Reopen this charge to add its purchase name.');
  if (!payment || await candidateToken(payment) !== receiptToken) throw changed();
  const {source, date, entryId, id} = payment;
  const month = date.slice(0, 7);
  const save = async token => {
    const [{payload}, rules] = await Promise.all([source.snapshot(month), source.read(paypalMonthlyRules, [])]);
    if (!payload) throw changed();
    const entries = await source.decode(month, payload);
    const emailMatches = payment.emailReceipt ? new Map([[entryId, payment.emailReceipt]]) : undefined;
    const purchase = walletPurchases(entries, rules, emailMatches).get(entryId);
    if (!purchase || await candidateToken({...purchase, id}) !== receiptToken) throw changed();
    const record = entries.find(([entry]) => entry === entryId)[1];
    const flags = {...record[4]};
    const name = receiptName.trim();
    const remember = Boolean(rememberMonthly ?? purchase.rememberMonthly) && Boolean(name);
    const remaining = rules.filter(rule => rule.entryId !== entryId);
    if (remember) {
      if (!purchase.monthlyKey || remaining.length >= 40)
        throw new AppError('This receipt cannot be used for monthly matching. Save the purchase name on its own.');
      remaining.push({entryId, key: purchase.monthlyKey, day: Number(date.slice(-2)), name});
    }
    if (name) {
      flags.paypalReceiptName = name;
      delete flags.paypalMonthlyExcluded;
    } else {
      delete flags.paypalReceiptName;
      if (purchase.monthlyName || purchase.receiptName) flags.paypalMonthlyExcluded = true;
    }
    if (Object.keys(flags).length) record[4] = flags;
    else record.length = 4;
    const updateRules = remember || remaining.length !== rules.length;
    await source.replaceMonth(month, entries, token, updateRules ? {name: paypalMonthlyRules, value: remaining} : undefined);
    return {message: 'PayPal purchase name saved.'};
  };
  return source === primary ? save(primaryToken) : source.lease(save);
}

export async function attachPaypalPurchases(env, primary, userId, store, month, snapshot, bankRows, receipts) {
  if (!bankRows.some(isPaypalDebit)) return bankRows;
  const {rows} = await matchingContext(env, primary, userId, store, month, undefined, snapshot, receipts);
  for (const {index, match} of rows) {
    if (!match) continue;
    const record = bankRows[index];
    record[4] = {...record[4], paypal: {...purchaseEvidence(match, match.emailReceipt),
      ...(match.receiptName ? {confirmed: true} : {})}};
  }
  return bankRows;
}

export async function paypalBreakdown(env, primary, userId, store, month, revision, summaryOnly = false) {
  const {source, synced, count, rows} = await matchingContext(env, primary, userId, store, month, revision);
  const matched = rows.filter(row => row.match).length;
  const pending = rows.filter(row => row.candidates.length).length;
  const summary = {source, synced, count, matched, pending, unmatched: count - matched - pending};
  if (summaryOnly) return summary;
  return {...summary, rows: await Promise.all(rows.filter(row => row.match || row.decision || row.candidates.length)
    .map(async ({index, decision, match, method, candidates}) => ({
      index, method, reviewed: Boolean(decision), unavailable: Boolean(decision?.choice && !match),
      match: match ? {...details(match), receiptToken: await candidateToken(match),
        canRememberMonthly: Boolean(match.monthlyKey), rememberMonthly: Boolean(match.rememberMonthly),
        monthlyName: match.emailReceipt ? undefined : match.monthlyName} : null,
      candidates: await Promise.all(candidates.map(async payment => ({...details(payment), token: await candidateToken(payment)}))),
    })))};
}

export function reviewPaypal(env, primary, userId, store, input) {
  const {month, revision, index, choice} = input;
  const review = async primaryToken => {
    const {rows, reviewsByMonth} = await matchingContext(env, primary, userId, store, month, revision);
    const row = rows.find(row => row.index === index);
    if (!row) throw new AppError('Choose a PayPal charge in this month.');
    if (choice === 'receipt') return saveReceiptName(row.match, input, primary, primaryToken);
    const key = row.decision?.month ?? month;
    const decisions = reviewsByMonth.get(key);
    if (choice === 'reset') {
      decisions.delete(row.id);
    } else {
      const dismissAutomatic = choice === null && row.match && !row.decision;
      if (!dismissAutomatic && (!row.candidates.length || row.decision || row.match))
        throw new AppError('The PayPal choices changed. Reopen this charge to review it.');
      let payment = null;
      if (choice !== null) {
        const tokens = await Promise.all(row.candidates.map(candidateToken));
        payment = row.candidates[tokens.indexOf(choice)];
        if (!payment) throw new AppError('The PayPal choices changed. Reopen this charge to review it.');
      }
      decisions.set(row.id, payment?.id ?? null);
    }
    if (decisions.size) await primary.write(reviewKey(key), [...decisions]);
    else await primary.clear(reviewKey(key));
    return {message: 'PayPal review saved.'};
  };
  return primary.lease(token => primary === store ? review(token) : store.lease(() => review(token)));
}
