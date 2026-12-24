import { banking } from './banking.js';
import { AppError } from './vault.js';
import { workspace } from './workspace.js';
import { bankTransferConcept, isOutgoingBizum, savedTransferConcept, transferConceptFromDetails, transferEvidence } from './transfers.js';
import { paypalReferences } from './paypal.js';
import { collectReceiptReferences } from './receipt-matches.js';
import { isPaypalBank, transferCandidate, transferStatus } from '../public/transaction-text.js';

const local = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

export function madrid(time) {
  const parts = Object.fromEntries(local.formatToParts(time).map(({type, value}) => [type, value]));
  return {day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour)};
}

export const validMonth = month => /^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '');
const dayMs = 86_400_000;

function cents(value) {
  if (typeof value !== 'string' || !/^-?\d{1,12}(?:\.\d{1,2}0{0,6})?$/.test(value))
    throw new AppError('The bank returned an unexpected amount. The previous report is still available.');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
}

export function collect(pages, start, end, collected = new Map(), repeated = new Map(), paypalWallet = false, details, captureReceipts = false) {
  for (const row of pages) {
    if (typeof row?.status !== 'string') throw new AppError('The bank returned an unexpected transaction status.');
    if (row.status !== 'BOOK') continue;
    const date = row.booking_date || row.value_date || row.transaction_date;
    if (typeof date !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date))
      throw new AppError('The bank returned an unexpected transaction date.');
    if (date < start || date > end) continue;
    const delta = row.credit_debit_indicator;
    if (paypalWallet && typeof row.transaction_amount?.currency === 'string' &&
        row.transaction_amount.currency !== 'EUR') continue;
    if (row.transaction_amount?.currency !== 'EUR' || !['CRDT', 'DBIT'].includes(delta))
      throw new AppError('The bank returned a transaction outside this personal EUR report’s scope.');
    const amount = cents(row.transaction_amount.amount) * (delta === 'DBIT' ? -1 : 1);
    const party = String((delta === 'DBIT' ? row.creditor : row.debtor)?.name ?? '').slice(0, 512);
    const description = String(row.remittance_information?.join(' | ') || row.note || '').slice(0, 1024);
    const record = [date, amount, party, description];
    const flags = transferEvidence(row);
    const references = paypalReferences(row, record, paypalWallet);
    const extraPaypalNote = paypalWallet && typeof row.note === 'string' && !description.includes(row.note) ?
      row.note.slice(0, 512) : undefined;
    const transfer = !paypalWallet && (flags || transferCandidate(description) || isOutgoingBizum(record));
    const transferConcept = transfer ? bankTransferConcept(row, party) : undefined;
    const receiptReferences = captureReceipts && amount < 0 ? collectReceiptReferences(row, description) : [];
    const evidence = references.length || extraPaypalNote || receiptReferences.length || transferConcept ?
      {...flags, ...(references.length ? {paypalReferences: references} : {}), ...(extraPaypalNote ? {paypalNote: extraPaypalNote} : {}),
        ...(transferConcept ? {transferConcept} : {}),
        ...(receiptReferences.length ? {receiptReferences} : {})} : flags;
    let key;
    if (row.entry_reference) {
      key = `ref:${row.entry_reference}`;
      const previous = collected.get(key);
      if (previous && JSON.stringify(previous.slice(0, 4)) !== JSON.stringify(record)) throw new AppError('The bank returned conflicting entries with the same reference.');
    } else {
      const fingerprint = JSON.stringify([...record, row.reference_number, row.balance_after_transaction?.amount]);
      const index = (repeated.get(fingerprint) ?? 0) + 1;
      repeated.set(fingerprint, index);
      key = `local:${fingerprint}:${index}`;
    }
    const previousEvidence = collected.get(key)?.[4];
    if (evidence || previousEvidence) record.push(evidence ?? previousEvidence);
    collected.set(key, record);
    if (details && amount < 0 && typeof row.transaction_id === 'string' && row.transaction_id)
      details.set(key, row.transaction_id);
  }
  return collected;
}

export async function sync(env, key, scheduledTime = null, clientFactory = banking,
  {refreshHistory, extendedHistory, paypalMonth, paypalHistory} = {}, store = workspace(env.DB, key)) {
  const period = madrid(scheduledTime ?? Date.now());
  if (scheduledTime !== null && period.hour !== 1) return;
  return store.lease(async token => {
    const state = await store.state();
    if (scheduledTime !== null && (!state.nightly || state.last_day === period.day)) return;
    try {
      const connection = await store.read('connection');
      if (!connection?.uid) throw new AppError('Connect your bank before syncing.');
      if (Date.parse(connection.expires) <= Date.now()) throw new AppError('Your consent expired. Renew it from Connect bank.');
      if (extendedHistory && !connection.extendedHistory) throw new AppError('Approve older history in Connect bank first.');
      const client = await clientFactory(env);
      await client.check();
      const paypalWallet = isPaypalBank(connection.bank);
      const options = {refreshHistory, extendedHistory};
      const now = new Date();
      const recent = importWindow(state.last_sync, options, now);
      const focus = paypalWallet && paypalMonth ? paypalMonth : undefined;
      const bankHistory = !paypalWallet && refreshHistory && connection.extendedHistory === true;
      let window = bankHistory ? importWindow(state.last_sync, {extendedHistory: true}, now) :
        paypalWallet && paypalHistory ? importWindow(state.last_sync,
        {refreshHistory: true, extendedHistory: connection.extendedHistory === true}, now) :
        focus ? importWindow(state.last_sync, {...options, paypalMonth: focus}, now) : recent;
      let historyLimited = focus && focus < window.from.slice(0, 7);
      const readTransactions = async ({from, today, until}) => {
        const collected = new Map();
        const repeated = new Map();
        const details = client.transactionDetails ? new Map() : undefined;
        for await (const page of client.pages(connection.uid, from, until))
          collect(page, from, today, collected, repeated, paypalWallet, details, true);
        return {collected, details};
      };
      const {collected, details} = await readTransactions(window).catch(error => {
        if (window.from === recent.from) throw error;
        window = recent;
        historyLimited = true;
        return readTransactions(recent);
      });

      const months = await store.readRange(window.from.slice(0, 7), window.today.slice(0, 7));
      if (details?.size) {
        if (paypalWallet) await fetchPaypalOverviews(client, connection.uid, details, collected, months, focus);
        else await fillBankTransferConcepts(client, connection.uid, details, collected, months);
      }
      const result = await mergeTransactions(store, token, collected, months, period.day, extendedHistory || bankHistory);
      if (bankHistory && historyLimited) return {message: `The bank limited the refresh to recent history. ${result.message}`};
      return historyLimited ? {...result, paypalHistoryLimited: true} : result;
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'Sync failed. The previous report is still available.';
      await store.failure(message, token);
      throw new AppError(message);
    }
  });
}

export function importWindow(lastSync, {refreshHistory, extendedHistory, paypalMonth} = {}, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const previous = lastSync?.slice(0, 10);
  const historyStart = Date.parse(today) - (extendedHistory ? 365 : 90) * dayMs;
  const normalStart = previous ? Date.parse(previous) - 7 * dayMs : historyStart;
  let start = extendedHistory ? historyStart : refreshHistory ? Math.min(historyStart, normalStart) : normalStart;
  if (validMonth(paypalMonth))
    start = Math.min(start, Math.max(historyStart, Date.parse(`${paypalMonth}-01`) - 7 * dayMs));
  return {from: new Date(start).toISOString().slice(0, 10), today, until: previous && !extendedHistory ? today : null};
}

async function fillBankTransferConcepts(client, uid, details, collected, months) {
  const lookups = [];
  for (const [id, detailId] of details) {
    const record = collected.get(id);
    const [date, amount, party, description, evidence] = record;
    if ((!transferStatus(party, description, evidence).internal && !isOutgoingBizum(record)) ||
        savedTransferConcept(record)) continue;
    const saved = months.get(date.slice(0, 7))?.get(id);
    if (saved?.[1] === amount && savedTransferConcept(saved)) continue;
    lookups.push({record, detailId});
    if (lookups.length === 8) break;
  }
  for (let index = 0; index < lookups.length; index += 4) {
    await Promise.all(lookups.slice(index, index + 4).map(async ({record, detailId}) => {
      try {
        const concept = transferConceptFromDetails(await client.transactionDetails(uid, detailId), record);
        if (concept) record[4] = {...record[4], transferConcept: concept};
      } catch {
        // A missing detail response should not prevent the bank history from syncing.
      }
    }));
  }
}

async function fetchPaypalOverviews(client, uid, details, collected, months, focus) {
  const saved = new Map([...months.values()].flatMap(month => [...month]));
  const lookups = [];
  const inFocus = date => Number(date.slice(0, 7) === focus);
  const attemptDate = id => saved.get(id)?.[4]?.paypalDetailChecked ?? '';
  const datedEntries = [...collected].sort(([idA, [a]], [idB, [b]]) =>
    attemptDate(idA).localeCompare(attemptDate(idB)) || inFocus(b) - inFocus(a) || b.localeCompare(a));
  for (const [id, record] of datedEntries) {
    const previous = saved.get(id);
    if (previous?.[1] === record[1] && previous[4]?.paypalOverview) {
      record[4] = {...record[4], paypalOverview: previous[4].paypalOverview};
    } else if (details.has(id) && lookups.length < 12) {
      lookups.push([id, record]);
    }
  }
  for (let index = 0; index < lookups.length; index += 4) {
    await Promise.all(lookups.slice(index, index + 4).map(async ([id, record]) => {
      record[4] = {...record[4], paypalDetailChecked: new Date().toISOString()};
      try {
        const detail = await client.transactionDetails(uid, details.get(id));
        if (detail.credit_debit_indicator && detail.credit_debit_indicator !== 'DBIT') return;
        if (detail.transaction_amount?.currency && detail.transaction_amount.currency !== 'EUR') return;
        const merchant = typeof detail.creditor?.name === 'string' ? detail.creditor.name.slice(0, 512) : undefined;
        const remittance = Array.isArray(detail.remittance_information) ? detail.remittance_information : [];
        const text = [...new Set([detail.summary, detail.description, detail.note, ...remittance]
          .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim().slice(0, 512)))].slice(0, 4);
        const references = paypalReferences(detail, [record[0], record[1], merchant, text.join(' | ')], true);
        const receiptReferences = [...new Set([...(record[4].receiptReferences ?? []), ...collectReceiptReferences(detail, text.join(' | '))])].slice(0, 12);
        if (merchant || text.length || references.length)
          record[4] = {...record[4], paypalOverview: {merchant, text, ...(references.length ? {references} : {})}};
        if (receiptReferences.length) record[4].receiptReferences = receiptReferences;
      } catch {
        // The list entry is still usable during a temporary detail failure.
      }
    }));
  }
}

async function mergeTransactions(store, token, collected, months, day, extendedHistory) {
  // Remove matched IDs in the overlap before adding corrected booking dates.
  const changed = new Set();
  const movedCategories = new Map();
  for (const [month, entries] of months) {
    for (const [id, archived] of entries) {
      const record = collected.get(id);
      if (!record || record[0].startsWith(month)) continue;
      const previousCategory = archived[4]?.category;
      if (previousCategory) movedCategories.set(id, previousCategory);
      keepSavedDetails(archived, record);
      entries.delete(id);
      changed.add(month);
    }
  }
  for (const [id, record] of collected) {
    const month = record[0].slice(0, 7);
    if (!months.has(month)) months.set(month, new Map());
    const entries = months.get(month);
    const previousRecord = entries.get(id);
    const previousEvidence = previousRecord?.[4];
    if (previousEvidence && JSON.stringify(previousRecord.slice(0, 4)) === JSON.stringify(record.slice(0, 4))) {
      if (!record[4]?.bizum && previousEvidence.bizum) record[4] = {...record[4], bizum: true};
      if (record[4]?.transfer === undefined && (previousEvidence.internal || previousEvidence.transfer))
        record[4] = {...record[4], internal: previousEvidence.internal, transfer: previousEvidence.transfer};
      if (!record[4]?.paypalReferences && previousEvidence.paypalReferences)
        record[4] = {...record[4], paypalReferences: previousEvidence.paypalReferences};
      if (!record[4]?.receiptReferences && previousEvidence.receiptReferences)
        record[4] = {...record[4], receiptReferences: previousEvidence.receiptReferences};
      if (!record[4]?.paypalNote && previousEvidence.paypalNote)
        record[4] = {...record[4], paypalNote: previousEvidence.paypalNote};
      if (!record[4]?.paypalOverview && previousEvidence.paypalOverview)
        record[4] = {...record[4], paypalOverview: previousEvidence.paypalOverview};
    }
    keepSavedDetails(previousRecord, record);
    const category = previousEvidence?.category ?? movedCategories.get(id);
    if (category) record[4] = {...record[4], category};
    if (JSON.stringify(previousRecord) !== JSON.stringify(record)) {
      entries.set(id, record);
      changed.add(month);
    }
  }
  let status = 'Transactions updated.';
  if (extendedHistory) {
    let earliest;
    for (const [date] of collected.values()) if (!earliest || date < earliest) earliest = date;
    status = earliest ? `Transactions imported. Earliest transaction returned: ${earliest}.` :
      'The bank returned no transactions for this history import.';
  }
  await store.commit(new Map([...changed].map(month => [month, months.get(month)])), token,
    new Date().toISOString(), day, status);
  return {message: status};
}

function keepSavedDetails(previous, record) {
  if (previous?.[1] !== record[1]) return;
  const {paypalReceiptName, paypalMonthlyExcluded, paypalDetailChecked, transferConcept, transferConceptImported} = previous[4] ?? {};
  if (transferConceptImported || (transferConcept && !record[4]?.transferConcept))
    record[4] = {...record[4], transferConcept, ...(transferConceptImported ? {transferConceptImported: true} : {})};
  if (paypalDetailChecked && !record[4]?.paypalDetailChecked) record[4] = {...record[4], paypalDetailChecked};
  if (paypalReceiptName) record[4] = {...record[4], paypalReceiptName};
  else if (paypalMonthlyExcluded) record[4] = {...record[4], paypalMonthlyExcluded};
}
