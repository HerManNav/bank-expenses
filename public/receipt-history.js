import { parseReceiptMail } from './receipt-content.js';

const maxArchive = 25_000_000;
const maxMessage = 1_000_000;
const maxEmails = 2_000;
const maxReceipts = 250;
const decoder = new TextDecoder();

function* mboxMessages(bytes) {
  let start = 0;
  let first = true;
  for (let line = 0; line < bytes.length;) {
    const newline = bytes.indexOf(10, line);
    const end = newline < 0 ? bytes.length : newline;
    const isEnvelope = bytes[line] === 70 && bytes[line + 1] === 114 && bytes[line + 2] === 111 &&
      bytes[line + 3] === 109 && bytes[line + 4] === 32 && end - line < 512 &&
      /^From \S+ (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b.*\b\d{4}\b/.test(decoder.decode(bytes.subarray(line, end)));
    if (first && !isEnvelope) throw new Error('Choose a Gmail MBOX file or original EML receipt.');
    if (isEnvelope) {
      if (start) yield bytes.subarray(start, line);
      start = end + 1;
    }
    first = false;
    line = end + 1;
  }
  if (start && start < bytes.length) yield bytes.subarray(start);
}

export async function collectPaypalReceiptHistory(files, parseMime, now = Date.now()) {
  if (files.some(file => !/\.(?:mbox|eml)$/i.test(file.name)) || files.reduce((total, file) => total + file.size, 0) > maxArchive)
    throw new Error('Choose EML or MBOX files up to 25 MB total.');
  const receipts = new Map();
  const conflicts = new Set();
  let scanned = 0;
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const messages = /\.mbox$/i.test(file.name) ? mboxMessages(bytes) : [bytes];
    for (const message of messages) {
      if (++scanned > maxEmails) throw new Error('Choose an export with at most 2,000 messages.');
      if (message.length > maxMessage) continue;
      let mail;
      try { mail = await parseMime(message); } catch { continue; }
      const receipt = parseReceiptMail({from: mail.from?.address, date: mail.date, subject: mail.subject,
        text: mail.text, html: mail.html}, now);
      if (receipt?.source !== 'PayPal') continue;
      const key = `${receipt.date}:${receipt.reference}`;
      if (conflicts.has(key)) continue;
      const previous = receipts.get(key);
      if (previous && (previous.cents !== receipt.cents || previous.merchant !== receipt.merchant ||
          previous.item && receipt.item && previous.item !== receipt.item)) {
        conflicts.add(key);
        receipts.delete(key);
        continue;
      }
      if (!previous || !previous.item && receipt.item) receipts.set(key, receipt);
      if (receipts.size > maxReceipts) throw new Error('Choose an export with at most 250 PayPal receipts.');
    }
  }
  return {receipts: [...receipts.values()], scanned};
}
