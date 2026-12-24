import { AppError } from './vault.js';
import { normalized, transferCandidate, transferLabel } from '../public/transaction-text.js';

const genericTransfer = /^(?:traspaso|traspas|transferencia|transfer|pago|pagament|sepa|bizum)(?: (?:intern[oa]?|emitid[oa]|recibid[oa]|enviad[oa]|enviat|emes[ao]?|rebut|rebuda|sent|received|sepa))*$/;
const transferWithRecipient = /^(?:traspaso|traspas|transferencia|transfer|bizum) (?:intern[oa] )?(?:emitid[oa]|recibid[oa]|enviad[oa]|enviat|emes|rebut|sent|received) (?:a|al|de|desde|from|to) /;
const referenceOnly = /^(?:(?:ref|referencia|id) [a-z0-9 ]+|[a-z]{0,4}\d{5,}[a-z0-9]*|(?:\d+ )+\d+)$/;
const conceptLabel = /(?:^|[|\n:.;–—-]\s*)(?:concepto|concepte|purpose|memo)\s*:\s*/iu;
const bizumLabel = /\bbizums?\b/;

export function isOutgoingBizum([, cents, party, description, evidence]) {
  return cents < 0 && (evidence?.bizum || bizumLabel.test(normalized(`${party} ${description}`)));
}

export function savedTransferConcept(record) {
  const [, , party, description, evidence] = record;
  if (evidence?.transferConcept || !isOutgoingBizum(record)) return evidence?.transferConcept;
  const remittance = conceptLabel.test(description) ? [description] : description.split(' | ');
  return bankTransferConcept({remittance_information: remittance}, party);
}

export function bankTransferConcept(row, party, alreadyShown = []) {
  const remittance = Array.isArray(row.remittance_information) ? row.remittance_information : [];
  const values = [...remittance, row.note].filter(value => typeof value === 'string').map(value => value.trim());
  const excluded = new Set([party, row.reference_number, ...alreadyShown]
    .filter(value => typeof value === 'string').map(normalized));
  const concepts = values.flatMap(value => {
    const label = conceptLabel.exec(value);
    const header = /^(.*?)(?:\s+\|\s+|\r?\n)/u.exec(value);
    const start = label ? label.index + label[0].length :
      header && genericTransfer.test(normalized(header[1])) ? header[0].length : 0;
    const memo = value.slice(start).trim();
    if (!memo || memo.length > 512 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(memo)) return [];
    const key = normalized(memo);
    if (!/\p{L}/u.test(key) || excluded.has(key) || genericTransfer.test(key) ||
        (!label && transferWithRecipient.test(key)) || referenceOnly.test(key) ||
        /^(?:n a|not provided|notprovided|sin concepto|sense concepte)$/.test(key)) return [];
    return [{memo, explicit: Boolean(label)}];
  });
  const labeled = concepts.filter(concept => concept.explicit);
  const candidates = new Set((labeled.length ? labeled : concepts).map(({memo}) => memo));
  if (candidates.size === 1) return candidates.values().next().value;
}

export function transferConceptFromDetails(detail, [date, cents, party, description]) {
  const amount = detail?.transaction_amount;
  if (!detail || (detail.booking_date && detail.booking_date !== date) ||
      (detail.credit_debit_indicator && detail.credit_debit_indicator !== 'DBIT') ||
      (amount && (amount.currency !== 'EUR' || Math.round(Number(amount.amount) * 100) !== -cents))) return undefined;
  return bankTransferConcept(detail, party, description.split(' | '));
}

export function transferEvidence(row) {
  const {code, sub_code: subCode, description} = row.bank_transaction_code ?? {};
  const internal = typeof description === 'string' && transferLabel('', description);
  const bizum = [code, subCode, description, row.note].some(value =>
    typeof value === 'string' && bizumLabel.test(normalized(value)));
  const transfer = [code, subCode, description].some(value =>
    typeof value === 'string' && (/\b(?:ICDT|RCDT)\b/i.test(value) || transferCandidate(value)));
  return internal || transfer || bizum ? {internal, transfer, ...(bizum ? {bizum} : {})} : undefined;
}

const reviewKey = month => `transfer-review:${month}`;
export const transferDecisions = (store, month) => store.read(reviewKey(month), {});

export async function reportRows(store, month, payload, receiptsFor) {
  const [entries, decisions] = await Promise.all([
    store.decode(month, payload),
    transferDecisions(store, month),
  ]);
  const receipts = await receiptsFor?.(entries, decisions);
  return entries.map(([id, record]) => {
    const origin = record[4];
    const flags = {internal: Boolean(origin?.internal), transfer: Boolean(origin?.transfer),
      category: origin?.category, decision: decisions[id], transferConcept: savedTransferConcept(record)};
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
  return store.lease(async token => {
    const {month, index, decision} = input;
    const entries = await reviewedDebit(store, input);
    const [id, record] = entries[index];
    const decisions = await store.read(reviewKey(month), {});
    if (decision === null) delete decisions[id];
    else decisions[id] = decision;
    if (decision === true && record[4]?.category) {
      clearCategory(record);
      await store.replaceMonth(month, entries, token, {name: reviewKey(month), value: decisions});
    } else await store.write(reviewKey(month), decisions);
    return {message: 'Transfer review saved.'};
  });
}

export async function reviewCategory(store, input) {
  return store.lease(async token => {
    const {month, index, category} = input;
    const entries = await reviewedDebit(store, input);
    const [, record] = entries[index];
    if (category === null) clearCategory(record);
    else record[4] = {...record[4], category};
    await store.replaceMonth(month, entries, token);
    return {message: category ? `Saved as ${category}.` : 'Automatic category restored.'};
  });
}

function clearCategory(record) {
  const evidence = record[4];
  if (!evidence) return;
  delete evidence.category;
  if (!Object.keys(evidence).length) record.length = 4;
}
