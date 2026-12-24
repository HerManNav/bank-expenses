import { isPaypalBank, transferStatus } from '../public/transaction-text.js';
import { collect } from './sync.js';
import { bankTransferConcept, isOutgoingBizum, savedTransferConcept, transferConceptFromDetails, transferDecisions } from './transfers.js';
import { AppError } from './vault.js';

const maximumDetails = 16;

function confirmedTransfer([id, [, cents, party, description, evidence]], decisions) {
  return cents < 0 && transferStatus(party, description, {...evidence, decision: decisions[id]}).internal;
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
    const transfers = entries.filter(entry => confirmedTransfer(entry, decisions) || isOutgoingBizum(entry[1]));
    if (offset + maximumDetails < transfers.length) result.nextOffset = offset + maximumDetails;
    const pending = transfers.slice(offset, offset + maximumDetails).filter(([, record]) => {
      const concept = savedTransferConcept(record);
      result.checked++;
      if (concept) result.available++;
      return !concept;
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
      let concept = listed[4]?.transferConcept ?? bankTransferConcept({remittance_information: listed[3].split(' | ')},
        record[2], record[3].split(' | '));
      if (!concept) {
        const detailId = detailIds.get(id);
        if (!detailId) {
          result.noDetailId++;
          continue;
        }
        result.detailReads++;
        try {
          concept = transferConceptFromDetails(await client.transactionDetails(connection.uid, detailId), record);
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

export async function importTransferConcepts(store, {month, revision, concepts}) {
  if (!Array.isArray(concepts) || !concepts.length || concepts.length > 100)
    throw new AppError('Paste 1 to 100 bank concepts for this month.');
  const amounts = new Map();
  for (const item of concepts) {
    const {date, cents, concept} = item ?? {};
    if (typeof date !== 'string' || date.length !== 10 || !date.startsWith(month + '-') ||
        !/^\d{4}-\d{2}-(?:0[1-9]|[12]\d|3[01])$/.test(date) ||
        new Date(date).toISOString().slice(0, 10) !== date || !Number.isSafeInteger(cents) || cents >= 0 ||
        typeof concept !== 'string' || !concept.trim() || concept.length > 512 || /\p{Cc}/u.test(concept))
      throw new AppError('Use a valid date, a negative EUR amount and a bank concept on each line.');
    const key = date + ':' + cents;
    if (!amounts.has(key)) amounts.set(key, new Set());
    amounts.get(key).add(concept.trim());
  }
  return store.lease(async token => {
    const [snapshot, decisions] = await Promise.all([store.snapshot(month), transferDecisions(store, month)]);
    if (snapshot.last_sync !== revision || !snapshot.payload) throw new AppError('The bank history changed. Reload and import again.');
    const entries = await store.decode(month, snapshot.payload);
    const debits = Map.groupBy(entries.filter(([, [, cents]]) => cents < 0), ([, [date, cents]]) => date + ':' + cents);
    const result = {imported: 0, alreadySaved: 0, noMatch: 0, conflict: 0};
    for (const [key, values] of amounts) {
      const matches = debits.get(key) ?? [];
      if (matches.length > 1 || values.size > 1) {
        result.conflict++;
        continue;
      }
      if (!matches.length || !confirmedTransfer(matches[0], decisions)) {
        result.noMatch++;
        continue;
      }
      const [, record] = matches[0];
      const concept = values.values().next().value;
      const previous = record[4]?.transferConcept;
      if (previous) {
        if (previous === concept) result.alreadySaved++;
        else result.conflict++;
      } else {
        record[4] = {...record[4], transferConcept: concept, transferConceptImported: true};
        result.imported++;
      }
    }
    if (result.imported) await store.replaceMonth(month, entries, token);
    return result;
  });
}
