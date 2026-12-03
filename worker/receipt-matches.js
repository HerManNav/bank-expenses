import { genericGoogleMerchant, normalized } from '../public/transaction-text.js';
import { receiptReference } from '../public/receipt-content.js';

const labeledReference = /\b(?:payment reference|transaction id|reference(?: id)?|order (?:number|id)|id\.? (?:de |del )(?:pedido|comanda)|id\.? de (?:la )?transacci[oó]n?|n[uú]mero de (?:pedido|comanda))\s*[:#]?\s*([a-z0-9][a-z0-9./_-]{7,79})(?![a-z0-9./_-])/giu;
const googleOrder = /\bGPA\.\d{4}-\d{4}-\d{4}-\d{5}(?:\.\.[0-9]+)?(?![\w.-])/gi;
const references = values => [...new Set(values.map(receiptReference).filter(Boolean))].slice(0, 12);
const textReferences = text => [...[...text.matchAll(labeledReference)].map(match => match[1]), ...(text.match(googleOrder) ?? [])];

export const receiptReferences = receipt => [receipt.reference, receipt.orderReference].filter(Boolean);

export function collectReceiptReferences(row, description) {
  return references([row.entry_reference, row.reference_number, row.bank_reference_id, row.end_to_end_id, ...textReferences(description)]);
}

function entryReferences(id, record) {
  const flags = record[4];
  return references([...(flags?.receiptReferences ?? []), ...(flags?.paypalReferences ?? []),
    ...(flags?.paypalOverview?.references ?? []), id.startsWith('ref:') ? id.slice(4) : '', ...textReferences(record[3])]);
}

function merchantKey(value) {
  const merchant = normalized(value);
  return genericGoogleMerchant.test(merchant) ? 'google' : merchant;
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
      const gap = Math.abs(Date.parse(date) - Date.parse(receipt.date));
      const sameReference = gap <= 604_800_000 && receiptReferences(receipt).some(ref => refs.includes(ref));
      const sameMerchant = paypalWallet && receipt.source === 'PayPal' && !receipt.exactOnly &&
        gap <= 86_400_000 && merchants.includes(merchantKey(receipt.merchant));
      if (sameReference || sameMerchant) candidates.push({id, receipt, strength: sameReference ? 2 : Number(gap === 0)});
    }
  }
  const matches = new Map();
  const used = new Set();
  const reserved = new Set();
  const reservedEntries = new Set();
  for (const rank of [2, 1, 0]) {
    const choices = candidates.filter(({id, receipt, strength}) => strength === rank && !used.has(receipt.reference) &&
      !matches.has(id) && !reserved.has(receipt.reference) && !reservedEntries.has(id));
    const byEntry = Map.groupBy(choices, choice => choice.id);
    const byReference = Map.groupBy(choices, choice => choice.receipt.reference);
    for (const [id, rows] of byEntry) {
      const receipt = rows[0].receipt;
      if (rows.length !== 1 || byReference.get(receipt.reference).length !== 1) continue;
      used.add(receipt.reference);
      matches.set(id, {merchant: receipt.merchant, description: receipt.item, source: receipt.source, references: receiptReferences(receipt)});
    }
    for (const {id, receipt} of choices) { reserved.add(receipt.reference); reservedEntries.add(id); }
  }
  return matches;
}
