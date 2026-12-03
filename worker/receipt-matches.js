import { genericGoogleMerchant, normalized, transferLabel } from '../public/transaction-text.js';
import { receiptReference } from '../public/receipt-content.js';

const labeledReference = /\b(?:payment reference|transaction id|reference(?: id)?|order (?:number|id)|id\.? (?:de |del )(?:pedido|comanda)|id\.? de (?:la )?transacci[oó]n?|n[uú]mero de (?:pedido|comanda))\s*[:#]?\s*([a-z0-9][a-z0-9./_-]{7,79})(?![a-z0-9./_-])/giu;
const labeledInvoice = /\b(?:invoice (?:number|id)|(?:n[uú]mero|id)(?: de(?: la)?)? factura)\s*[:#]?\s*([a-z0-9][a-z0-9./_-]{7,79})(?![a-z0-9./_-])/giu;
const googleOrder = /\bGPA\.\d{4}-\d{4}-\d{4}-\d{5}(?:\.\.[0-9]+)?(?![\w.-])/gi;
const dayMs = 86_400_000;
const legalSuffix = / (?:ltd|limited|llc|inc|corp|corporation|gmbh|s l u|s l|s a|sl|slu|sas|sarl|sociedad limitada|uab|ab|b v|bv)$/;
const merchantField = /^(?:merchant|comercio|comerç|seller|vendedor|venedor|beneficiario|beneficiari)\s*:\s*(.+)$/iu;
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
  const merchant = normalized(value.replace(/^pay\s?pal\s*\*\s*/i, ''));
  return genericGoogleMerchant.test(merchant) ? 'google' : merchant.replace(legalSuffix, '');
}

export function matchEmailReceipts(entries, receipts, paypalWallet = false) {
  if (!receipts.length) return new Map();
  const eligible = [...entries].filter(([, [, cents, party, description, flags]]) =>
    cents < 0 && !flags?.internal && !transferLabel(party, description));
  const byAmount = Map.groupBy(receipts, receipt => receipt.cents);
  const candidates = [];
  for (const [id, record] of eligible) {
    const [date, cents, party, description, flags] = record;
    const refs = entryReferences(id, record);
    const memo = [...description.split(' | '), ...(flags?.paypalOverview?.text ?? [])];
    const invoices = references(memo.flatMap(part => [...part.matchAll(labeledInvoice)].map(match => match[1])));
    const merchants = [party, flags?.paypalOverview?.merchant, ...memo.map(part => merchantField.exec(part)?.[1])]
      .filter(Boolean).map(merchantKey);
    const options = byAmount.get(-cents) ?? [];
    for (const receipt of options) {
      const gap = Math.abs(Date.parse(date) - Date.parse(receipt.purchaseDate ?? receipt.date));
      const sameTransaction = gap <= 7 * dayMs && refs.includes(receipt.reference);
      const sameOrder = gap <= 7 * dayMs && refs.includes(receipt.orderReference);
      const sameMerchant = paypalWallet && receipt.source === 'PayPal' && !receipt.exactOnly &&
        merchants.includes(merchantKey(receipt.merchant));
      const sameInvoice = sameMerchant && gap <= 7 * dayMs && invoices.includes(receipt.invoiceReference);
      if (sameTransaction) candidates.push({id, receipt, strength: 4});
      else if (sameOrder) candidates.push({id, receipt, strength: 3});
      else if (sameInvoice) candidates.push({id, receipt, strength: 2});
      else if (sameMerchant && gap <= dayMs) candidates.push({id, receipt, strength: Number(gap === 0)});
    }
  }
  const matches = new Map();
  const used = new Set();
  const reserved = new Set();
  const reservedEntries = new Set();
  for (const rank of [4, 3, 2, 1, 0]) {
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
