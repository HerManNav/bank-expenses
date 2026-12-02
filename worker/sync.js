import { banking } from './banking.js';
import { AppError, lease, readVault, seal, unseal } from './vault.js';
import { transferEvidence } from './transfers.js';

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
    throw new AppError('ING returned an unexpected amount. The previous report is still available.');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2));
}

export function collect(pages, start, end, collected = new Map(), repeated = new Map()) {
  for (const row of pages) {
    if (typeof row?.status !== 'string') throw new AppError('ING returned an unexpected transaction status.');
    if (row.status !== 'BOOK') continue;
    const date = row.booking_date || row.value_date || row.transaction_date;
    if (typeof date !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date))
      throw new AppError('ING returned an unexpected transaction date.');
    if (date < start || date > end) continue;
    const delta = row.credit_debit_indicator;
    if (row.transaction_amount?.currency !== 'EUR' || !['CRDT', 'DBIT'].includes(delta))
      throw new AppError('ING returned a transaction outside this personal EUR report’s scope.');
    const amount = cents(row.transaction_amount.amount) * (delta === 'DBIT' ? -1 : 1);
    const party = String((delta === 'DBIT' ? row.creditor : row.debtor)?.name ?? '').slice(0, 512);
    const description = String(row.remittance_information?.join(' | ') || row.note || '').slice(0, 1024);
    const record = [date, amount, party, description];
    const evidence = transferEvidence(row);
    let key;
    if (row.entry_reference) {
      key = `ref:${row.entry_reference}`;
      const previous = collected.get(key);
      if (previous && JSON.stringify(previous.slice(0, 4)) !== JSON.stringify(record)) throw new AppError('ING returned conflicting entries with the same reference.');
    } else {
      const fingerprint = JSON.stringify([...record, row.reference_number, row.balance_after_transaction?.amount]);
      const index = (repeated.get(fingerprint) ?? 0) + 1;
      repeated.set(fingerprint, index);
      key = `local:${fingerprint}:${index}`;
    }
    const previousEvidence = collected.get(key)?.[4];
    if (evidence || previousEvidence) record.push(evidence ?? previousEvidence);
    collected.set(key, record);
  }
  return collected;
}

export async function sync(env, key, scheduledTime = null, clientFactory = banking, {refreshHistory, extendedHistory} = {}) {
  const db = env.DB;
  const period = madrid(scheduledTime ?? Date.now());
  if (scheduledTime !== null && period.hour !== 1) return;
  return lease(db, async token => {
    const state = await db.prepare('SELECT last_sync, last_day, nightly FROM sync_state WHERE id = 1').first();
    if (scheduledTime !== null && (!state.nightly || state.last_day === period.day)) return;
    try {
      const connection = await readVault(db, key, 'connection');
      if (!connection) throw new AppError('Connect ING before syncing.');
      if (Date.parse(connection.expires) <= Date.now()) throw new AppError('Your consent expired. Renew it from Connect ING.');
      if (extendedHistory && !connection.extendedHistory) throw new AppError('Approve older history in Connect ING first.');
      const today = new Date().toISOString().slice(0, 10);
      const previous = state.last_sync?.slice(0, 10);
      const historyStart = Date.parse(today) - (extendedHistory ? 365 : 90) * 86_400_000;
      const normalStart = previous ? Date.parse(previous) - 7 * 86_400_000 : historyStart;
      const start = extendedHistory ? historyStart : refreshHistory ? Math.min(historyStart, normalStart) : normalStart;
      const from = new Date(start).toISOString().slice(0, 10);
      const client = await clientFactory(env);
      await client.check();
      const collected = new Map();
      const repeated = new Map();
      for await (const page of client.pages(connection.uid, from, previous && !extendedHistory ? today : null))
        collect(page, from, today, collected, repeated);

      const existing = await db.prepare('SELECT month, payload FROM months WHERE month >= ? AND month <= ?')
        .bind(from.slice(0, 7), today.slice(0, 7)).all();
      const months = new Map(await Promise.all(existing.results.map(async ({month, payload}) =>
        [month, new Map(await unseal(key, `month:${month}`, payload))])));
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
        if (!record[4] && (previousEvidence?.internal || previousEvidence?.transfer) &&
            JSON.stringify(previousRecord.slice(0, 4)) === JSON.stringify(record))
          record[4] = {internal: previousEvidence.internal, transfer: previousEvidence.transfer};
        const category = previousEvidence?.category ?? movedCategories.get(id);
        if (category) record[4] = {...record[4], category};
        if (JSON.stringify(previousRecord) !== JSON.stringify(record)) {
          entries.set(id, record);
          changed.add(month);
        }
      }
      const inserts = await Promise.all([...changed].map(async month => {
        const entries = months.get(month);
        if (!entries.size) return db.prepare('DELETE FROM months WHERE month = ? AND EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND lease = ?)').bind(month, token);
        return db.prepare(`INSERT INTO months SELECT ?, ? WHERE EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND lease = ?)
          ON CONFLICT(month) DO UPDATE SET payload = excluded.payload`).bind(month, await seal(key, `month:${month}`, [...entries]), token);
      }));
      let status = 'Transactions updated.';
      if (extendedHistory) {
        let earliest;
        for (const [date] of collected.values()) if (!earliest || date < earliest) earliest = date;
        status = earliest ? `Older history checked. Earliest transaction returned: ${earliest}.` :
          'ING returned no transactions for the older history request.';
      }
      const results = await db.batch([...inserts, db.prepare('UPDATE sync_state SET last_sync = ?, last_day = ?, status = ? WHERE id = 1 AND lease = ?')
        .bind(new Date().toISOString(), period.day, status, token)]);
      if (!results.at(-1).meta.changes) throw new AppError('The sync window ended. The previous report is still available.');
      return {message: status};
    } catch (error) {
      const message = error instanceof AppError ? error.message : 'Sync failed. The previous report is still available.';
      await db.prepare('UPDATE sync_state SET status = ? WHERE id = 1 AND lease = ?').bind(message, token).run();
      throw new AppError(message);
    }
  });
}
