import { AppError } from './vault.js';
import { transferCandidate, transferLabel } from '../public/transaction-text.js';

export function transferEvidence(row) {
  const {code, sub_code: subCode, description} = row.bank_transaction_code ?? {};
  const internal = typeof description === 'string' && transferLabel('', description);
  const transfer = [code, subCode, description].some(value =>
    typeof value === 'string' && (/\b(?:ICDT|RCDT)\b/i.test(value) || transferCandidate(value)));
  return internal || transfer ? {internal, transfer} : undefined;
}

const reviewKey = month => `transfer-review:${month}`;
export const transferDecisions = (store, month) => store.read(reviewKey(month), {});

export async function reportRows(store, month, payload, receiptsFor) {
  const [entries, decisions] = await Promise.all([
    store.decode(month, payload),
    transferDecisions(store, month),
  ]);
  const receipts = receiptsFor?.(entries);
  return entries.map(([id, record]) => {
    const origin = record[4];
    const flags = {internal: Boolean(origin?.internal), transfer: Boolean(origin?.transfer),
      category: origin?.category, decision: decisions[id], transferConcept: origin?.transferConcept};
    const receipt = receipts?.get(id);
    if (receipt) Object.assign(flags, receipt);
    const row = record.slice(0, 4);
    return flags.internal || flags.transfer || flags.category || flags.decision !== undefined || flags.transferConcept || receipt ?
      [...row, flags] : row;
  });
}

async function reviewedDebit(store, {month, revision, index}) {
  const current = await store.snapshot(month);
  if (current.last_sync !== revision || !current.payload) throw new AppError('The month changed. Reload it before reviewing charges.');
  const entries = await store.decode(month, current.payload);
  if (!entries[index] || entries[index][1][1] >= 0) throw new AppError('Choose a debit in this month.');
  return entries;
}

export async function reviewTransfer(store, input) {
  return store.lease(async () => {
    const {month, index, decision} = input;
    const entries = await reviewedDebit(store, input);
    const id = entries[index][0];
    const decisions = await store.read(reviewKey(month), {});
    if (decision === null) delete decisions[id];
    else decisions[id] = decision;
    await store.write(reviewKey(month), decisions);
    return {message: 'Transfer review saved.'};
  });
}

export async function reviewCategory(store, input) {
  return store.lease(async token => {
    const {month, index, category} = input;
    const entries = await reviewedDebit(store, input);
    const [, record] = entries[index];
    const evidence = {...record[4]};
    if (category === null) delete evidence.category;
    else evidence.category = category;
    if (Object.keys(evidence).length) record[4] = evidence;
    else record.length = 4;
    await store.replaceMonth(month, entries, token);
    return {message: category ? `Saved as ${category}.` : 'Automatic category restored.'};
  });
}
