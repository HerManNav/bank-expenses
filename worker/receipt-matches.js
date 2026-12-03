import { normalized } from '../public/transaction-text.js';
import { receiptReference } from './receipt-content.js';

const labeledReference = /\b(?:payment reference|transaction id|reference(?: id)?|order(?: number| id)?|id\.? de (?:la )?transacci[oó]n|n[uú]mero de pedido|n[uú]mero de comanda)\s*[:#]?\s*([a-z0-9][a-z0-9./_-]{7,79})(?![a-z0-9./_-])/giu;
const references = values => [...new Set(values.map(receiptReference).filter(Boolean))].slice(0, 12);
const textReferences = text => [...text.matchAll(labeledReference)].map(match => match[1]);

export function collectReceiptReferences(row, description) {
  return references([row.entry_reference, row.reference_number, row.bank_reference_id, row.end_to_end_id, ...textReferences(description)]);
}

function entryReferences(id, record) {
  const flags = record[4];
  return references([...(flags?.receiptReferences ?? []), ...(flags?.paypalReferences ?? []),
    ...(flags?.paypalOverview?.references ?? []), id.startsWith('ref:') ? id.slice(4) : '', ...textReferences(record[3])]);
}

function merchantKey(value) {
  return normalized(value).replace(/^google (?:payments?(?: ireland)?|commerce)(?: (?:ltd|limited|llc))?$/, 'google');
}

export function matchEmailReceipts(entries, receipts, paypalWallet = false) {
  if (!receipts.length) return new Map();
  const eligible = [...entries].filter(([, record]) => record[1] < 0 && !record[4]?.internal);
  const byAmount = Map.groupBy(receipts, receipt => receipt.cents);
  const candidates = [];
  for (const [id, record] of eligible) {
    const [date, cents, party, , flags] = record;
    const refs = entryReferences(id, record);
    const merchants = [party, flags?.paypalOverview?.merchant].filter(Boolean).map(merchantKey);
    const options = byAmount.get(-cents) ?? [];
    for (const receipt of options) {
      const sameReference = refs.includes(receipt.reference) && Math.abs(Date.parse(date) - Date.parse(receipt.date)) <= 604_800_000;
      if (sameReference || (paypalWallet && receipt.source === 'PayPal' && receipt.date === date &&
          merchants.includes(merchantKey(receipt.merchant)))) candidates.push({id, receipt, sameReference});
    }
  }
  const matches = new Map();
  const used = new Set();
  const reserved = new Set(candidates.filter(({sameReference}) => sameReference).map(({receipt}) => receipt.reference));
  const reservedEntries = new Set(candidates.filter(({sameReference}) => sameReference).map(({id}) => id));
  for (const exact of [true, false]) {
    const choices = candidates.filter(({id, receipt, sameReference}) => sameReference === exact && !used.has(receipt.reference) &&
      !matches.has(id) && (exact || !reserved.has(receipt.reference) && !reservedEntries.has(id)));
    const byEntry = Map.groupBy(choices, choice => choice.id);
    const byReference = Map.groupBy(choices, choice => choice.receipt.reference);
    for (const [id, rows] of byEntry) {
      const receipt = rows[0].receipt;
      if (rows.length !== 1 || byReference.get(receipt.reference).length !== 1) continue;
      used.add(receipt.reference);
      matches.set(id, {merchant: receipt.merchant, description: receipt.item, source: receipt.source});
    }
  }
  return matches;
}
