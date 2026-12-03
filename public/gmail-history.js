import { parseReceiptMail } from './receipt-content.js';

export const gmailScope = 'https://www.googleapis.com/auth/gmail.readonly';
const messageEndpoint = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const supportedSenders = ['servicio@paypal.es', 'service@paypal.es', 'service@paypal.com', 'service@intl.paypal.com'];
const paymentSubjects = ['Recibo de su pago', 'Ha enviado un pago', 'Has enviado un pago', 'Rebut del pagament',
  'Has enviat un pagament', 'Receipt for your PayPal payment', 'Receipt for your payment', 'You sent a payment', 'You paid'];

function header(part, name) {
  return part?.headers?.find(item => item.name.toLowerCase() === name)?.value ?? '';
}

function bodyText(part) {
  const data = part.body?.data;
  if (!data) return '';
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(header(part, 'content-type'))?.[1] ?? 'utf-8';
  const bytes = Uint8Array.fromBase64(data, {alphabet: 'base64url'});
  try { return new TextDecoder(charset).decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

function purchaseFromMessage(message, decodeWords, now) {
  const root = message.payload;
  const from = decodeWords(header(root, 'from'));
  const sender = (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
  if (!supportedSenders.includes(sender)) return null;
  const authentication = header(root, 'authentication-results');
  const verifiedDomain = /^mx\.google\.com;/i.test(authentication) &&
    /\bdmarc=pass\b[^;]{0,256}\bheader\.from=([a-z0-9.-]+)/i.exec(authentication)?.[1]?.toLowerCase();
  const senderDomain = sender.split('@')[1];
  const authenticated = verifiedDomain && (senderDomain === verifiedDomain || senderDomain.endsWith(`.${verifiedDomain}`));
  const bodies = {text: '', html: ''};
  const addParts = (part, depth) => {
    if (!part || depth > 12 || part.filename || /attachment/i.test(header(part, 'content-disposition'))) return;
    const field = {'text/plain': 'text', 'text/html': 'html'}[part.mimeType];
    if (field && !bodies[field]) bodies[field] = bodyText(part);
    for (const child of part.parts ?? []) addParts(child, depth + 1);
  };
  addParts(root, 0);
  const timestamp = Number(message.internalDate);
  const receipt = parseReceiptMail({from, subject: decodeWords(header(root, 'subject')),
    date: header(root, 'date') || undefined, receivedAt: timestamp > 0 && timestamp <= now + 86_400_000 ? new Date(timestamp).toISOString() : undefined,
    ...bodies}, now);
  return receipt?.source === 'PayPal' ? {...receipt, ...(!authenticated ? {exactOnly: true} : {})} : null;
}

async function gmailJson(url, token, fetcher) {
  const response = await fetcher(url, {headers: {Authorization: `Bearer ${token}`},
    redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(20_000)});
  if (response.status === 401 || response.status === 403) throw new Error('Gmail access expired or was declined. Connect Gmail to retry.');
  if (!response.ok) throw new Error('Gmail did not finish loading receipts. Try again.');
  const limit = 1_500_000;
  if (!response.body || Number(response.headers.get('content-length')) > limit) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > limit) return null;
      text += decoder.decode(value, {stream: true});
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export async function importGmailHistory(token, decodeWords, save, {now = Date.now(), fetcher = fetch} = {}) {
  const after = Math.floor((now - 365 * 86_400_000) / 1000);
  const query = `after:${after} {${supportedSenders.map(sender => `from:${sender}`).join(' ')}} ` +
    `{${paymentSubjects.map(subject => `subject:"${subject}"`).join(' ')}}`;
  const seenPages = new Set();
  const seenMessages = new Set();
  let matched = 0;
  let oversized = 0;
  let pageToken;
  do {
    const list = new URL(messageEndpoint);
    list.search = new URLSearchParams({q: query, maxResults: '100', fields: 'messages(id),nextPageToken'});
    if (pageToken) list.searchParams.set('pageToken', pageToken);
    const result = await gmailJson(list, token, fetcher);
    if (!result || (result.messages !== undefined && !Array.isArray(result.messages))) throw new Error('Gmail returned an unexpected receipt list.');
    const receipts = [];
    const ids = (result.messages ?? []).map(message => message.id).filter(id => {
      if (typeof id !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(id)) throw new Error('Gmail returned an invalid message reference.');
      if (seenMessages.has(id)) return false;
      seenMessages.add(id);
      return true;
    });
    for (let index = 0; index < ids.length; index += 5) {
      const messages = await Promise.all(ids.slice(index, index + 5).map(id => {
        const url = new URL(`${messageEndpoint}/${id}`);
        url.search = new URLSearchParams({format: 'full', fields: 'internalDate,payload(mimeType,filename,headers,body,parts)'});
        return gmailJson(url, token, fetcher);
      }));
      for (const message of messages) {
        if (!message) { oversized++; continue; }
        const receipt = purchaseFromMessage(message, decodeWords, now);
        if (receipt) receipts.push(receipt);
      }
    }
    if (receipts.length) await save(receipts);
    matched += receipts.length;
    pageToken = result.nextPageToken;
    if (pageToken && (typeof pageToken !== 'string' || pageToken.length > 4096 || seenPages.has(pageToken)))
      throw new Error('Gmail returned an unexpected receipt page. Try again.');
    seenPages.add(pageToken);
  } while (pageToken);
  return {matched, oversized};
}
