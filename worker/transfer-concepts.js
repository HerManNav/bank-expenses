import { isPaypalBank, normalized, transferStatus } from '../public/transaction-text.js';
import { collect } from './sync.js';
import { transferDecisions } from './transfers.js';
import { AppError } from './vault.js';

const genericMemo = /^(?:traspaso|traspas|transferencia|transfer|pago|pagament|sepa)(?: (?:intern[oa]|emitid[oa]|recibid[oa]|enviad[oa]|emes[ao]?|rebut|rebuda|sent|received|sepa))*$/;
const referenceOnly = /^(?:(?:ref|referencia|id) [a-z0-9 ]+|[a-z]{0,4}\d{5,}[a-z0-9]*|(?:\d+ )+\d+)$/;
const maximumDetails = 16;

function providerConcept(values, party, description) {
  const alreadyShown = new Set([party, ...description.split(' | ')].map(normalized));
  for (const value of values) {
    if (typeof value !== 'string') continue;
    for (const part of value.split(/[|\r\n]/)) {
      const memo = part.trim().replace(/^(?:concepto|concepte|purpose|memo)\s*:\s*/iu, '').trim();
      const key = normalized(memo);
      if (key && /\p{L}/u.test(key) && !alreadyShown.has(key) &&
          !genericMemo.test(key) && !referenceOnly.test(key) && !/^(?:n a|not provided|sin concepto|sense concepte)$/.test(key))
        return memo.slice(0, 512);
    }
  }
}

function fromDetails(detail, [date, cents, party, description]) {
  const amount = detail?.transaction_amount;
  if (!detail || (detail.booking_date && detail.booking_date !== date) ||
      (detail.credit_debit_indicator && detail.credit_debit_indicator !== 'DBIT') ||
      (amount && (amount.currency !== 'EUR' || Math.round(Number(amount.amount) * 100) !== -cents))) return undefined;
  const remittance = Array.isArray(detail.remittance_information) ? detail.remittance_information : [];
  return providerConcept([...remittance, detail.note], party, description);
}

export async function checkTransferConcepts(store, {month, revision, offset = 0}, clientFactory) {
  return store.lease(async token => {
    const [snapshot, connection, decisions] = await Promise.all([
      store.snapshot(month), store.read('connection'), transferDecisions(store, month),
    ]);
    if (snapshot.last_sync !== revision) throw new AppError('The bank history changed. Reload and check again.');
    if (!connection?.uid || isPaypalBank(connection.bank) || Date.parse(connection.expires) <= Date.now())
      throw new AppError('Connect your bank or renew its approval before checking concepts.');
    const result = {checked: 0, available: 0, fromDetails: 0, detailReads: 0, noDetailId: 0,
      notMatched: 0, failures: 0};
    if (!snapshot.payload) return result;
    const entries = await store.decode(month, snapshot.payload);
    const confirmed = entries.filter(([id, [, cents, party, description, evidence]]) =>
      cents < 0 && transferStatus(party, description, {...evidence, decision: decisions[id]}).internal);
    if (offset + maximumDetails < confirmed.length) result.nextOffset = offset + maximumDetails;
    const pending = confirmed.slice(offset, offset + maximumDetails).filter(([, record]) => {
      const evidence = record[4];
      result.checked++;
      if (evidence?.transferConcept) result.available++;
      return !evidence?.transferConcept;
    });
    if (!pending.length) return result;

    const dates = pending.map(([, [date]]) => date).sort();
    const from = dates[0];
    const until = dates.at(-1);
    const collected = new Map();
    const repeated = new Map();
    const detailIds = new Map();
    let client;
    try {
      client = await clientFactory();
      for await (const page of client.pages(connection.uid, from, until))
        collect(page, from, until, collected, repeated, false, detailIds);
    } catch {
      result.failures = pending.length;
      return result;
    }

    let saved = 0;
    for (const [id, record] of pending) {
      const listed = collected.get(id);
      if (!listed || listed[0] !== record[0] || listed[1] !== record[1]) {
        result.notMatched++;
        continue;
      }
      let concept = providerConcept([listed[4]?.transferConcept, listed[3]], record[2], record[3]);
      if (!concept) {
        const detailId = detailIds.get(id);
        if (!detailId) {
          result.noDetailId++;
          continue;
        }
        result.detailReads++;
        try {
          concept = fromDetails(await client.transactionDetails(connection.uid, detailId), record);
          if (concept) result.fromDetails++;
        } catch { result.failures++; }
      }
      if (!concept) continue;
      record[4] = {...record[4], transferConcept: concept};
      result.available++;
      saved++;
    }
    if (saved) await store.replaceMonth(month, entries, token);
    return result;
  });
}
