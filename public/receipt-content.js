import { normalized } from './transaction-text.js';

const dayMs = 86_400_000;
const paypalAddress = /@(?:[a-z0-9-]+\.)*paypal\.(?:com|es)$/i;
const transactionLabels = ['transaction id', 'paypal transaction id', 'id de transaccion', 'id de la transaccion', 'identificador de transaccion', 'id de la transaccio', 'identificador de la transaccio'];
const orderLabels = ['order id', 'order number', 'id de pedido', 'id del pedido', 'numero de pedido', 'id de comanda', 'numero de comanda'];
const invoiceLabels = ['invoice id', 'invoice number', 'numero de factura', 'id de factura', 'numero de la factura'];
const purchaseDateLabels = ['transaction date', 'date of transaction', 'payment date', 'date of payment',
  'fecha de la transaccion', 'fecha de transaccion', 'fecha del pago', 'data de la transaccio', 'data del pagament'];
const merchantLabels = ['payment to', 'paid to', 'merchant', 'seller', 'pago a', 'pagado a', 'comercio', 'vendedor', 'pagament a', 'comerc', 'venedor'];
const amountLabels = ['total paid', 'payment total', 'payment amount', 'amount paid', 'total amount', 'total', 'importe total', 'importe del pago', 'importe', 'total pagat', 'import total'];
const itemLabels = ['item title', 'item name', 'item description', 'product name', 'description', 'nombre del articulo', 'nombre del articulo o producto', 'descripcion', 'nom de l article', 'descripcio'];
const paymentDetailsLabels = new Set(['view payment details', 'see payment details', 'ver detalles del pago',
  'ver los detalles del pago', 'veure els detalls del pagament', 'mostra els detalls del pagament']);
const compactQuantity = /^(?:(?<title>.+?)\s+)?(?:qty\.?|quantity|cant\.?|cantidad|quant\.?|quantitat)\s*:?\s*[1-9]\d{0,4}(?:\s+(?<price>.{1,80}))?$/iu;
const mailLines = text => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const monthNames = [
  'jan january ene enero gen gener', 'feb february febrero febrer', 'mar march marzo marc', 'apr april abr abril',
  'may mayo maig', 'jun june junio juny', 'jul july julio juliol', 'aug august ago agosto agost',
  'sep sept september septiembre set setembre', 'oct october octubre', 'nov november noviembre novembre',
  'dec december dic diciembre des desembre',
];
const receiptMonths = new Map(monthNames.flatMap((names, index) => names.split(' ').map(name => [name, index + 1])));

const display = value => {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim();
  return text && !/(?:@|https?:|www\.)/i.test(text) ? text.slice(0, 160) : '';
};

export function receiptReference(value) {
  const reference = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z0-9][A-Z0-9./_-]{7,79}$/.test(reference) && /[0-9]/.test(reference) && !/^0+$/.test(reference) ? reference : '';
}

function euros(value) {
  const text = String(value ?? '').replace(/\s+/gu, '');
  if (!/^\d{1,9}(?:[.,]\d{3})*(?:[.,]\d{2})?$/.test(text)) return null;
  const decimal = /[.,](\d{2})$/.exec(text);
  const whole = (decimal ? text.slice(0, -3) : text).replace(/[.,]/g, '');
  const cents = Number(whole) * 100 + Number(decimal?.[1] ?? 0);
  return Number.isSafeInteger(cents) && cents > 0 && cents <= 99_999_999_999 ? cents : null;
}

export function paymentTotal(value) {
  if (typeof value !== 'string' || value.length > 80 || !/(?:EUR|€)/i.test(value)) return null;
  const amount = /^(?:(?:EUR|€)\s*){0,2}([\d.,\s]+?)(?:\s*(?:EUR|€)){0,2}$/i.exec(value.trim());
  return amount ? euros(amount[1]) : null;
}

function decodeHtml(text) {
  const entities = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', euro: '€', ndash: '–'};
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (original, entity) => {
    if (entity[0] !== '#') return entities[entity.toLowerCase()] ?? original;
    const point = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : original;
  });
}

function htmlText(html) {
  return decodeHtml(html
    .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)\s*>/gi, '')
    .replace(/<\/?(?:br|p|div|li|tr|th|td|h[1-6])\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ''));
}

export function emailText(mail) {
  return typeof mail.text === 'string' && mail.text.trim() ? mail.text : htmlText(typeof mail.html === 'string' ? mail.html : '');
}

function field(lines, labels) {
  for (const [index, line] of lines.entries()) {
    const colon = line.indexOf(':');
    if (labels.includes(normalized(colon < 0 ? line : line.slice(0, colon))))
      return colon < 0 ? lines[index + 1] : line.slice(colon + 1).trim() || lines[index + 1];
  }
}

export function mailbox(value) {
  if (typeof value !== 'string' || value.length > 512) return '';
  return (/<([^<>]+)>\s*$/.exec(value)?.[1] ?? value).trim().toLowerCase();
}

export function gmailForwardingCode(mail) {
  if (mailbox(mail.from) !== 'forwarding-noreply@google.com') return undefined;
  const subject = normalized(typeof mail.subject === 'string' ? mail.subject : '');
  if (!/\b(?:forwarding confirmation|confirmacion (?:de )?reenvio|confirmacio (?:de )?reenviament)\b/.test(subject)) return undefined;
  const lines = emailText(mail).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const code = field(lines, ['confirmation code', 'verification code', 'codigo de confirmacion', 'codigo de verificacion', 'codi de confirmacio']);
  return /^\d{6,12}$/.test(code ?? '') ? code : undefined;
}

function compactPaypalItem(lines) {
  const start = lines.findIndex(line => paymentDetailsLabels.has(normalized(line)));
  if (start < 0) return '';
  const section = lines.slice(start + 1, start + 13);
  const total = section.findIndex(line => /^(?:subtotal|total|importe total|import total)(?:$| \d)/.test(normalized(line)));
  if (total < 0) return '';
  const purchase = section.slice(0, total);
  const quantities = purchase.flatMap((line, index) => {
    const match = compactQuantity.exec(line);
    return match ? [{index, ...match.groups}] : [];
  });
  if (quantities.length !== 1) return '';
  const [{index, title, price}] = quantities;
  const afterQuantity = purchase.slice(index + 1);
  if (price && afterQuantity.length || !paymentTotal(price ?? afterQuantity.join(' '))) return '';
  const label = [...purchase.slice(0, index), title].filter(Boolean).join(' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  return display(label);
}

function paypalTableItem(html) {
  const rows = html.split(/<tr\b[^>]*>/i).slice(1).map(fragment => {
    const row = fragment.split(/<\/tr\s*>/i, 1)[0];
    return [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi)].map(([, text]) => htmlText(text).trim());
  });
  const headings = rows.findIndex(([title, price, quantity]) => itemLabels.includes(normalized(title ?? '')) &&
    /^(?:unit price|precio (?:por unidad|unitario)|preu unitari)$/.test(normalized(price ?? '')) &&
    /^(?:qty|quantity|cantidad|quantitat)$/.test(normalized(quantity ?? '')));
  if (headings < 0) return '';
  const items = [];
  for (const [title, , quantity, amount] of rows.slice(headings + 1)) {
    if (!/^\d+$/.test(quantity ?? '') || !paymentTotal(amount)) break;
    items.push(display(title.split('\n')[0]));
    if (items.length > 1) return '';
  }
  return items[0] ?? '';
}

function paypalItem(mail, lines) {
  const explicit = display(field(lines, itemLabels));
  if (explicit && !/^(?:unit price|qty|amount|precio (?:por unidad|unitario)|cantidad|importe|preu unitari|quantitat)$/.test(normalized(explicit))) return explicit;
  const html = typeof mail.html === 'string' ? mail.html : '';
  return paypalTableItem(html) || compactPaypalItem(lines) || (html ? compactPaypalItem(mailLines(htmlText(html))) : '');
}

export function documentDate(value, receivedAt, now) {
  const date = Date.parse(value ?? receivedAt);
  if (!Number.isFinite(date) || date > now + dayMs || date < now - 400 * dayMs) return '';
  return new Date(date).toISOString().slice(0, 10);
}

export function receiptCalendarDate(value) {
  if (!value) return undefined;
  let date = /^\d{4}-\d{2}-\d{2}(?=$|T|\s)/.exec(value)?.[0];
  if (!date) {
    const numeric = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?=$|\s)/.exec(value);
    const text = normalized(value).replace(/\b(?:de|del|d)\s+/g, '');
    const parts = /^(?<day>\d{1,2}) (?<month>[a-z]+) (?<year>\d{4})(?: |$)/.exec(text) ??
      /^(?<month>[a-z]+) (?<day>\d{1,2}) (?<year>\d{4})(?: |$)/.exec(text);
    if (numeric) {
      const [, day, month, year] = numeric;
      date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    } else if (parts && receiptMonths.has(parts.groups.month)) {
      const {day, month, year} = parts.groups;
      date = `${year}-${String(receiptMonths.get(month)).padStart(2, '0')}-${day.padStart(2, '0')}`;
    }
  }
  const parsed = Date.parse(date);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date ? date : undefined;
}

function purchaseDate(value, messageDate) {
  const date = receiptCalendarDate(value);
  const delay = Date.parse(messageDate) - Date.parse(date);
  return delay >= -dayMs && delay <= 14 * dayMs ? date : undefined;
}

function paypalReceipt(mail, now) {
  const lines = mailLines(emailText(mail));
  const payment = [...lines, typeof mail.subject === 'string' ? mail.subject : ''].map(line =>
    /^(?:you (?:sent (?:a payment of )?|paid )(?<amount>.+?) to |(?:(?:ha|has) (?:enviado|realizado) (?:un pago de )?|(?:ha|has) pagado )(?<amountEs>.+?) a |(?:(?:has|heu) enviat (?:un pagament de )?|(?:has|heu) pagat )(?<amountCa>.+?) a )(?<merchant>.{1,160}?)[.!]?$/iu.exec(line.slice(0, 512)))
    .find(Boolean)?.groups;
  const subject = normalized(typeof mail.subject === 'string' ? mail.subject : '');
  const orderReference = receiptReference(field(lines, orderLabels));
  const invoiceReference = receiptReference(field(lines, invoiceLabels));
  const transactionReference = receiptReference(field(lines, transactionLabels));
  const reference = transactionReference || (/\b(?:recibo de su pago a|rebut del pagament|receipt for your paypal payment)\b/.test(subject) ? orderReference : '');
  const merchant = display(field(lines, merchantLabels) ?? payment?.merchant);
  const cents = paymentTotal(field(lines, amountLabels) ?? payment?.amount ?? payment?.amountEs ?? payment?.amountCa);
  const date = documentDate(mail.date, mail.receivedAt, now);
  if (!reference || !merchant || !cents || !date) return null;
  const purchased = purchaseDate(field(lines, purchaseDateLabels), date);
  return {source: 'PayPal', reference, merchant, cents, date, item: paypalItem(mail, lines),
    ...(orderReference && orderReference !== reference ? {orderReference} : {}),
    ...(invoiceReference && invoiceReference !== reference && invoiceReference !== orderReference ? {invoiceReference} : {}),
    ...(purchased && purchased !== date ? {purchaseDate: purchased} : {})};
}

export function importedPaypalReceipt(value, now = Date.now()) {
  if (value?.source !== 'PayPal' || typeof value.date !== 'string' || value.date !== documentDate(value.date, undefined, now) ||
      !Number.isSafeInteger(value.cents) || value.cents <= 0 || value.cents > 99_999_999_999) return null;
  const reference = receiptReference(value.reference);
  const orderReference = receiptReference(value.orderReference);
  const invoiceReference = receiptReference(value.invoiceReference);
  const purchased = typeof value.purchaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.purchaseDate)
    ? purchaseDate(value.purchaseDate, value.date) : undefined;
  const merchant = display(value.merchant);
  if (!reference || !merchant) return null;
  return {source: 'PayPal', reference, merchant, date: value.date, cents: value.cents, item: display(value.item),
    ...(orderReference && orderReference !== reference ? {orderReference} : {}),
    ...(invoiceReference && invoiceReference !== reference && invoiceReference !== orderReference ? {invoiceReference} : {}),
    ...(purchased && purchased !== value.date ? {purchaseDate: purchased} : {}), ...(value.exactOnly === true ? {exactOnly: true} : {})};
}

function structuredReceipt(mail, now) {
  const html = typeof mail.html === 'string' ? mail.html : '';
  const orders = [];
  for (const [, json] of html.matchAll(/<script\b[^>]*\btype\s*=\s*['"]application\/ld\+json['"][^>]*>([\s\S]*?)<\/script\s*>/giu)) {
    let markup;
    try { markup = JSON.parse(json); } catch { continue; }
    const candidates = Array.isArray(markup) ? markup : markup?.['@graph'] ?? [markup];
    if (!Array.isArray(candidates)) continue;
    for (const order of candidates) {
      if (order?.['@type'] !== 'Order' || !/^(?:https?:\/\/)?schema\.org\/?$/.test(order['@context'] ?? markup?.['@context'] ?? '') ||
          /order(?:cancelled|returned|problem)/i.test(order.orderStatus ?? '')) continue;
      const merchant = display(typeof order.merchant === 'string' ? order.merchant : order.merchant?.name);
      const reference = receiptReference(order.orderNumber);
      const date = documentDate(order.orderDate ?? mail.date, mail.receivedAt, now);
      const cents = order.priceCurrency === 'EUR' ? euros(order.price) : null;
      const offers = Array.isArray(order.acceptedOffer) ? order.acceptedOffer : [order.acceptedOffer];
      const item = offers.length === 1 ? display(offers[0]?.itemOffered?.name) : '';
      if (merchant && reference && date && cents) orders.push({source: 'Receipt', merchant, reference, date, cents, item});
      if (orders.length > 1) return null;
    }
  }
  return orders[0] ?? null;
}

export function parseReceiptMail(mail, now = Date.now()) {
  const subject = normalized(typeof mail.subject === 'string' ? mail.subject : '');
  const sender = mailbox(mail.from);
  if (!sender || /\b(?:refund|refunded|reembolso|reemborsament|request for money|solicitud de dinero|payment received|pago recibido|pagament rebut)\b/.test(subject)) return null;
  if (!paypalAddress.test(sender)) return structuredReceipt(mail, now);
  if (/^(?:payment (?:authorization|request|pending)|authorization (?:of|for)|pending payment|invoice (?:from|reminder)|autorizacion de pago|pago pendiente|solicitud de pago|recordatorio de factura|autoritzacio de pagament|pagament pendent|sol licitud de pagament)\b/.test(subject)) return null;
  return paypalReceipt(mail, now) ?? structuredReceipt(mail, now);
}
