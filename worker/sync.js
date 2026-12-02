import { banking } from './banking.js';
import { AppError } from './vault.js';
import { workspace } from './workspace.js';
import { transferEvidence } from './transfers.js';
import { paypalReferences } from './paypal.js';
import { isPaypalBank } from '../public/transaction-text.js';

const local = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

export function madrid(time) {
  const parts = Object.fromEntries(local.formatToParts(time).map(({type, value}) => [type, value]));
  return {day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour)};
}

export const validMonth = month => /^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '');

function cents(value) {
  if (typeof value !== 'string' || !/^-?\d{1,12}(?:\.\d{1,2}0{0,6})?$/.test(value))
    throw new AppError('The bank returned an unexpected amount. The previous report is still available.');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
}

export function collect(pages, start, end, collected = new Map(), repeated = new Map(), paypalWallet = false, details) {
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
    const evidence = references.length || extraPaypalNote ?
      {...flags, ...(references.length ? {paypalReferences: references} : {}), ...(extraPaypalNote ? {paypalNote: extraPaypalNote} : {})} : flags;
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
  {refreshHistory, extendedHistory} = {}, store = workspace(env.DB, key)) {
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
      const {from, today, until} = importWindow(state.last_sync, {refreshHistory, extendedHistory});
      const client = await clientFactory(env);
      await client.check();
      const collected = new Map();
      const repeated = new Map();
      const paypalWallet = isPaypalBank(connection.bank);
      const details = paypalWallet && client.transactionDetails ? new Map() : undefined;
      for await (const page of client.pages(connection.uid, from, until))
        collect(page, from, today, collected, repeated, paypalWallet, details);

      const months = await store.readRange(from.slice(0, 7), today.slice(0, 7));
      if (details?.size) await fetchPaypalOverviews(client, connection.uid, details, collected, months);
      return await mergeTransactions(store, token, collected, months, period.day, extendedHistory);
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'Sync failed. The previous report is still available.';
      await store.failure(message, token);
      throw new AppError(message);
    }
  });
}

export function importWindow(lastSync, {refreshHistory, extendedHistory} = {}, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const previous = lastSync?.slice(0, 10);
  const historyStart = Date.parse(today) - (extendedHistory ? 365 : 90) * 86_400_000;
  const normalStart = previous ? Date.parse(previous) - 7 * 86_400_000 : historyStart;
  const start = extendedHistory ? historyStart : refreshHistory ? Math.min(historyStart, normalStart) : normalStart;
  return {from: new Date(start).toISOString().slice(0, 10), today, until: previous && !extendedHistory ? today : null};
}

async function fetchPaypalOverviews(client, uid, details, collected, months) {
  const saved = new Map([...months.values()].flatMap(month => [...month])
    .filter(([, record]) => record[4]?.paypalOverview));
  const lookups = [];
  for (const [id, record] of [...collected].sort((a, b) => b[1][0].localeCompare(a[1][0]))) {
    const previous = saved.get(id);
    if (previous?.[1] === record[1]) {
      record[4] = {...record[4], paypalOverview: previous[4].paypalOverview};
    } else if (details.has(id) && lookups.length < 12) {
      lookups.push([id, record]);
    }
  }
  for (let index = 0; index < lookups.length; index += 4) {
    await Promise.all(lookups.slice(index, index + 4).map(async ([id, record]) => {
      try {
        const detail = await client.transactionDetails(uid, details.get(id));
        if (detail.credit_debit_indicator && detail.credit_debit_indicator !== 'DBIT') return;
        if (detail.transaction_amount?.currency && detail.transaction_amount.currency !== 'EUR') return;
        const merchant = typeof detail.creditor?.name === 'string' ? detail.creditor.name.slice(0, 512) : undefined;
        const remittance = Array.isArray(detail.remittance_information) ? detail.remittance_information : [];
        const text = [...new Set([detail.summary, detail.description, detail.note, ...remittance]
          .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim().slice(0, 512)))].slice(0, 4);
        record[4] = {...record[4], paypalOverview: {merchant, text}};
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
      if (record[4]?.transfer === undefined && (previousEvidence.internal || previousEvidence.transfer))
        record[4] = {...record[4], internal: previousEvidence.internal, transfer: previousEvidence.transfer};
      if (!record[4]?.paypalReferences && previousEvidence.paypalReferences)
        record[4] = {...record[4], paypalReferences: previousEvidence.paypalReferences};
      if (!record[4]?.paypalNote && previousEvidence.paypalNote)
        record[4] = {...record[4], paypalNote: previousEvidence.paypalNote};
      if (!record[4]?.paypalOverview && previousEvidence.paypalOverview)
        record[4] = {...record[4], paypalOverview: previousEvidence.paypalOverview};
    }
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
