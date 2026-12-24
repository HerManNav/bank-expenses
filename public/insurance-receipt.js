import { insurancePolicyLabel, isInsuranceCategory, namedInsuranceCategory } from './insurance.js';
import { documentDate, emailText, paymentTotal, receiptCalendarDate, receiptReference } from './receipt-content.js';
import { normalized } from './transaction-text.js';

const issuers = {
  'Línea Directa': {domains: ['lineadirecta.es', 'lineadirecta.com', 'lineadirectaaseguradora.com'], aliases: 'linea directa|lineadirecta|linia directa|linea direct|lineadirec'},
  MAPFRE: {domains: ['mapfre.es', 'mapfre.com'], aliases: 'mapfre'},
  Allianz: {domains: ['allianz.es', 'allianz.com'], aliases: 'allianz'},
  'Allianz Direct': {domains: ['allianzdirect.es'], aliases: 'allianz direct|allianzdirect'},
  AXA: {domains: ['axa.es'], aliases: 'axa'},
  Caser: {domains: ['caser.es'], aliases: 'caser'},
  'DKV': {domains: ['dkv.es', 'dkvseguros.com'], aliases: 'dkv|d k v'},
  FIATC: {domains: ['fiatc.es'], aliases: 'fiatc|f i a t c'},
  Generali: {domains: ['generali.es'], aliases: 'generali'},
  'Helvetia': {domains: ['helvetia.es', 'helvetia.com'], aliases: 'helvetia'},
  'Mutua Madrileña': {domains: ['mutua.es'], aliases: 'mutua madrilena|mutuamadrilena'},
  'Mutua de Propietarios': {domains: ['mutuadepropietarios.es'], aliases: 'mutua de propietarios|mutua propietarios'},
  Ocaso: {domains: ['ocaso.es'], aliases: 'ocaso'},
  Occident: {domains: ['occident.com'], aliases: 'occident'},
  Pelayo: {domains: ['pelayo.com'], aliases: 'pelayo'},
  Reale: {domains: ['reale.es'], aliases: 'reale'},
  Sanitas: {domains: ['sanitas.es'], aliases: 'sanitas'},
  Santalucía: {domains: ['santalucia.es'], aliases: 'santa lucia|santalucia'},
  'SegurCaixa Adeslas': {domains: ['segurcaixaadeslas.es'], aliases: 'segurcaixa adeslas|segurcaixa|adeslas'},
  Zurich: {domains: ['zurich.es'], aliases: 'zurich'},
  ARAG: {domains: ['arag.es'], aliases: 'arag'},
  ASISA: {domains: ['asisa.es'], aliases: 'asisa'},
  Verti: {domains: ['verti.es'], aliases: 'verti'},
};

export const insuranceReceiptDomains = [...new Set(Object.values(issuers).flatMap(({domains}) => domains))];
export const insuranceReceiptSubjects = ['póliza', 'pòlissa', 'renovación', 'renovació', 'recibo', 'rebut', 'renewal', 'policy', 'premium', 'insurance receipt'];
export const maxInsurancePdfBytes = 1_000_000;
const merchantPatterns = Object.entries(issuers).map(([name, {aliases}]) =>
  [name, new RegExp(`\\b(?:${aliases})(?:\\b|(?=\\d{3,}\\b))`)]);
const documentSubject = /\b(?:poliza|polissa|policy|renovacion|renovacio|renewal|recibo|rebut|premium|insurance receipt)\b/;
const ineligibleSubject = /\b(?:presupuesto|pressupost|cotizacion|quote|reembols[oa]|devolucion|refund|cancelacion|cancel lacio|baja (?:de |del )|forma de pago|payment method|forma de pagament|impagad[oa]|rechazad[oa]|pagament rebutjat|failed payment|overdue)\b/;
const productField = /^(?:ramo|product[eo]|modalidad|modalitat|tipo de seguro|tipus d asseguranca|insurance type|type of cover)\s*[:–-]\s*(.+)$/i;
const amountPatterns = [
  /^(?:primer(?:o)? recibo|proximo recibo|primer rebut|proper rebut|first instal[l]?ment|next payment)\s*[:–-]?\s*(.*)$/i,
  /^(?:total a pagar|total (?:amount )?due|amount (?:paid|due)|importe (?:total|del recibo|del pago|de la prima)|import (?:total|del rebut|de la prima))\s*[:–-]?\s*(.*)$/i,
  /(?:^|\b)(?:prima (?:de (?:su|tu|la poliza|la asseguranca|su seguro|tu seguro) |total |anual )?(?:es de )?|premium (?:amount|paid|due)\s*)(?:[:–-]\s*|(?=\d))(.*)$/i,
];
const amountInLine = /^(?<amount>(?:(?:EUR|euros?)\s*)?\d[\d.,\u00a0 ]{0,24}\s*(?:€|EUR|euros?)?)(?=$|\s*[,;.]\s+|\s+)/i;
const dueField = /^(?:fecha (?:de (?:cobro|pago|cargo|vencimiento)|prevista de cobro)|(?:vencimiento|cobro) del recibo|data (?:de (?:cobrament|pagament|venciment)|prevista de cobrament)|venciment del rebut|payment date|due date|scheduled debit)\s*[:–-]?\s*(.*)$/i;
const policyNumber = /\b(?:poliza|polissa|policy)\s+(?:(?:n(?:[º°o]|um(?:ero)?)?\.?[º°]?|number|id)\s*)?[:#]?\s*([a-z0-9][a-z0-9./_-]{7,39})\b/i;
const dayMs = 86_400_000;

function fold(line) {
  return line.normalize('NFD').replace(/\p{M}/gu, '').trim();
}

export function insuranceIssuer(domain) {
  return Object.keys(issuers).find(name => issuers[name].domains.some(known => domain === known || domain.endsWith(`.${known}`)));
}

export function statementInsuranceIssuer(party, description) {
  const text = normalized(`${party} ${description}`);
  const matching = merchantPatterns.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  const distinct = matching.includes('Allianz Direct') ? matching.filter(name => name !== 'Allianz') : matching;
  return distinct.length === 1 ? distinct[0] : undefined;
}

export function isInsuranceReceiptSubject(subject) {
  const text = normalized(subject);
  return documentSubject.test(text) && !ineligibleSubject.test(text);
}

function insuranceLines(value) {
  return value.slice(0, 100_000).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

function categoryFromLines(lines) {
  const categories = new Set();
  for (const [index, line] of lines.entries()) {
    const text = normalized(line);
    const named = productField.exec(fold(line).replace(/[’']/g, ' '))?.[1];
    const category = named ? namedInsuranceCategory(normalized(named)) : insurancePolicyLabel(text);
    if (category !== undefined) categories.add(category);
    if (/\b(?:poliza|polissa|policy|seguro|asseguranca|insurance)(?: de| d| for)?$/.test(text) && lines[index + 1]) {
      const continued = insurancePolicyLabel(`${text} ${normalized(lines[index + 1])}`);
      if (continued !== undefined) categories.add(continued);
    }
  }
  return categories;
}

function chargeAmount(lines) {
  for (const pattern of amountPatterns) {
    const amounts = new Set();
    for (const [index, line] of lines.entries()) {
      const match = pattern.exec(fold(line));
      if (!match) continue;
      const value = amountInLine.exec(match[1] || lines[index + 1] || '')?.groups.amount;
      const cents = paymentTotal(value?.replace(/\beuros?\b/gi, 'EUR'));
      if (cents) amounts.add(cents);
    }
    if (amounts.size) return amounts.size === 1 ? amounts.values().next().value : null;
  }
}

function dueDate(lines, noticeDate) {
  const distinct = new Set();
  for (const [index, line] of lines.entries()) {
    const due = dueField.exec(fold(line));
    if (!due) continue;
    const date = receiptCalendarDate(due[1] || lines[index + 1]);
    if (Math.abs(Date.parse(date) - Date.parse(noticeDate)) <= 45 * dayMs) distinct.add(date);
  }
  return distinct.size > 1 ? null : distinct.values().next().value;
}

export async function insuranceMailReceipt(mail, issuer, messageId, attachments, now) {
  if (!Object.hasOwn(issuers, issuer) || !isInsuranceReceiptSubject(mail.subject)) return null;
  const notice = documentDate(mail.date, mail.receivedAt, now);
  if (!notice) return null;
  const body = insuranceLines(emailText(mail));
  const documents = [[mail.subject, ...body], ...attachments.map(insuranceLines)];
  const categories = new Set(documents.flatMap(lines => [...categoryFromLines(lines)]));
  const amounts = new Set(documents.map(chargeAmount));
  const dates = new Set(documents.map(lines => dueDate(lines, notice)));
  amounts.delete(undefined);
  dates.delete(undefined);
  if (categories.size !== 1 || categories.has(null) || categories.has('Insurance') || amounts.size !== 1 || amounts.has(null) || dates.size > 1 || dates.has(null)) return null;
  const [item] = categories;
  const [cents] = amounts;
  const [due] = dates;
  const date = due ?? notice;
  const policyIds = new Set(documents.flatMap(lines => lines.map(line => receiptReference(policyNumber.exec(fold(line))?.[1])).filter(Boolean)));
  if (policyIds.size > 1) return null;
  const [policy] = policyIds;
  // The token is only used to collapse repeated copies of the same renewal. Policy numbers stay in the browser.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([issuer, policy ?? messageId, date, cents, item])));
  return {source: 'Insurance', merchant: issuer, reference: `INS-${new Uint8Array(digest).toHex()}`, item, cents, date, estimatedDate: !due};
}

export function importedInsuranceReceipt(value, now = Date.now()) {
  const date = typeof value?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.date) ? Date.parse(value.date) : NaN;
  if (value?.source !== 'Insurance' || !Object.hasOwn(issuers, value.merchant) ||
      !isInsuranceCategory(value.item) || value.item === 'Insurance' || !/^INS-[a-f\d]{64}$/.test(value.reference) ||
      !Number.isSafeInteger(value.cents) || value.cents <= 0 || value.cents > 99_999_999_999 ||
      typeof value.estimatedDate !== 'boolean' || !(date >= now - 400 * dayMs && date <= now + 45 * dayMs) ||
      new Date(date).toISOString().slice(0, 10) !== value.date) return null;
  const {source, merchant, reference, item, cents, estimatedDate} = value;
  return {source, merchant, reference, item, cents, date: value.date, estimatedDate};
}

export function insuranceChargeInWindow(day, receipt) {
  const days = (Date.parse(day) - Date.parse(receipt.date)) / dayMs;
  return receipt.estimatedDate ? days >= -1 && days <= 21 : Math.abs(days) <= 3;
}
