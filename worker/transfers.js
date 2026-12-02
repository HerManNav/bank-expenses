import { AppError, lease, readVault, seal, unseal, writeVault } from './vault.js';
import { transferCandidate, transferLabel } from '../public/transaction-text.js';

export function transferEvidence(row) {
  const {code, sub_code: subCode, description} = row.bank_transaction_code ?? {};
  const internal = typeof description === 'string' && transferLabel('', description);
  const transfer = [code, subCode, description].some(value =>
    typeof value === 'string' && (/\b(?:ICDT|RCDT)\b/i.test(value) || transferCandidate(value)));
  return internal || transfer ? {internal, transfer} : undefined;
}

const reviewKey = month => `transfer-review:${month}`;

export async function reportRows(db, key, month, payload) {
  const [entries, decisions] = await Promise.all([
    unseal(key, `month:${month}`, payload),
    readVault(db, key, reviewKey(month), {}),
  ]);
  return entries.map(([id, record]) => {
    const origin = record[4];
    const flags = {internal: Boolean(origin?.internal), transfer: Boolean(origin?.transfer),
      category: origin?.category, decision: decisions[id]};
    const row = record.slice(0, 4);
    return flags.internal || flags.transfer || flags.category || flags.decision !== undefined ? [...row, flags] : row;
  });
}

async function reviewedDebit(db, key, {month, revision, index}) {
  const current = await db.prepare('SELECT s.last_sync, m.payload FROM sync_state s LEFT JOIN months m ON m.month = ? WHERE s.id = 1')
    .bind(month).first();
  if (current.last_sync !== revision || !current.payload) throw new AppError('The month changed. Reload it before reviewing charges.');
  const entries = await unseal(key, `month:${month}`, current.payload);
  if (!entries[index] || entries[index][1][1] >= 0) throw new AppError('Choose a debit in this month.');
  return entries;
}

export async function reviewTransfer(db, key, input) {
  return lease(db, async () => {
    const {month, index, decision} = input;
    const entries = await reviewedDebit(db, key, input);
    const id = entries[index][0];
    const decisions = await readVault(db, key, reviewKey(month), {});
    if (decision === null) delete decisions[id];
    else decisions[id] = decision;
    await writeVault(db, key, reviewKey(month), decisions);
    return {message: 'Transfer review saved.'};
  });
}

export async function reviewCategory(db, key, input) {
  return lease(db, async token => {
    const {month, index, category} = input;
    const entries = await reviewedDebit(db, key, input);
    const [, record] = entries[index];
    const evidence = {...record[4]};
    if (category === null) delete evidence.category;
    else evidence.category = category;
    if (Object.keys(evidence).length) record[4] = evidence;
    else record.length = 4;
    const payload = await seal(key, `month:${month}`, entries);
    const result = await db.prepare('UPDATE months SET payload = ? WHERE month = ? AND EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND lease = ?)')
      .bind(payload, month, token).run();
    if (!result.meta.changes) throw new AppError('The review window ended. Reload the page and try again.');
    return {message: category ? `Saved as ${category}.` : 'Automatic category restored.'};
  });
}
