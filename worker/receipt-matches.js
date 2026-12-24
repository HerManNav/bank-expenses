import { genericGoogleMerchant, isPaypalCharge, normalized, transferCandidate, transferLabel, transferStatus } from '../public/transaction-text.js';
import { receiptReference } from '../public/receipt-content.js';
import { insuranceChargeInWindow, statementInsuranceIssuer } from '../public/insurance-receipt.js';
import { listWorkspaces, workspace } from './workspace.js';
import { vaultKey } from './vault.js';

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
  const byAmount = Map.groupBy(receipts.filter(receipt => receipt.source !== 'Insurance'), receipt => receipt.cents);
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

export function insuranceReceiptCandidates(entries, byAmount, decisions = {}) {
  const matches = [];
  for (const [id, [date, cents, party, description, flags]] of entries) {
    const receipts = byAmount.get(-cents);
    if (!receipts || flags?.transfer || isPaypalCharge(party, description) || transferCandidate(`${party} ${description}`) ||
        transferStatus(party, description, {...flags, decision: decisions[id]}).internal) continue;
    const issuer = statementInsuranceIssuer(party, description);
    if (!issuer) continue;
    for (const receipt of receipts) if (receipt.merchant === issuer && insuranceChargeInWindow(date, receipt)) matches.push({id, receipt});
  }
  return matches;
}

function adjacentMonth(month, offset) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

export async function matchInsuranceReceipts(env, primary, userId, store, month, entries, receipts, decisions) {
  const byAmount = Map.groupBy(receipts.filter(receipt => receipt.source === 'Insurance'), receipt => receipt.cents);
  const matches = byAmount.size ? insuranceReceiptCandidates(entries, byAmount, decisions) : [];
  if (!matches.length) return new Map();
  const byEntry = Map.groupBy(matches, match => match.id);
  const byReference = Map.groupBy(matches, match => match.receipt.reference);
  const unique = matches.filter(({id, receipt}) => byEntry.get(id).length === 1 && byReference.get(receipt.reference).length === 1);
  if (!unique.length) return new Map();
  // Only months with a candidate trigger the extra reads. Include adjacent months and the user's other accounts.
  const neighbors = Map.groupBy(unique.map(({receipt}) => receipt), receipt => receipt.cents);
  const from = adjacentMonth(month, -1), to = adjacentMonth(month, 1);
  const accounts = await listWorkspaces(env.DB, userId);
  const conflicts = new Set((await Promise.all(accounts.map(async ({id}) => {
    const scope = `workspace:${id}`;
    const target = id === store.accountId ? store : id ? workspace(env.DB, await vaultKey(env, scope), scope) : primary;
    const archive = await target.readRange(from, to);
    if (target === store) archive.delete(month);
    return [...archive.values()].flatMap(rows => insuranceReceiptCandidates(rows, neighbors).map(match => match.receipt.reference));
  }))).flat());
  return new Map(unique.filter(({receipt}) => !conflicts.has(receipt.reference)).map(({id, receipt}) =>
    [id, {source: receipt.source, merchant: receipt.merchant, description: receipt.item}]));
}
