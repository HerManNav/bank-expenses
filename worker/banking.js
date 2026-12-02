import { AppError } from './vault.js';

const API = 'https://api.enablebanking.com';
const approvalOrigins = new Set(['https://auth.enablebanking.com', 'https://tilisy.enablebanking.com']);
const encoder = new TextEncoder();
const scopeError = 'Use a Production Enable Banking app with Account Information (AIS) only.';
const endpoint = /^\/accounts\/[0-9a-f-]{36}\/transactions(?:\/(?:[A-Za-z0-9_.!~*'()-]|%[0-9A-F]{2}){1,1536})?$/;
const bankName = /^ING(?: (?:Bank|Direct))?$/i;
export const applicationIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const encode = data => data.toBase64({alphabet: 'base64url', omitPadding: true});

export const sameBank = (name, selected) => name === selected || bankName.test(name) && bankName.test(selected);

export class BankApprovalError extends AppError {
  constructor(outcome, message) {
    super(message);
    this.outcome = outcome;
  }
}

export async function banking(env, redirectUrl = `${env.APP_ORIGIN}/auth/callback`) {
  if (!applicationIdPattern.test(env.ENABLE_BANKING_APP_ID ?? '')) throw new AppError('Set the Enable Banking application ID first.');
  const pem = env.ENABLE_BANKING_PRIVATE_KEY ?? '';
  if (!pem.trim().startsWith('-----BEGIN PRIVATE KEY-----')) throw new AppError('Set the Enable Banking PKCS#8 private key as a Worker secret.');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.fromBase64(pem.replace(/-----[^-]+-----|\s/g, '')),
    {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['sign']);
  const head = {typ: 'JWT', alg: 'RS256', kid: env.ENABLE_BANKING_APP_ID};
  let token;
  let expiry = 0;

  async function authorization() {
    const now = Math.floor(Date.now() / 1000);
    if (now < expiry - 30) return token;
    const claims = {iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: now, exp: now + 300};
    const content = [head, claims].map(part => encode(encoder.encode(JSON.stringify(part)))).join('.');
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(content)));
    token = `Bearer ${content}.${encode(signature)}`;
    expiry = claims.exp;
    return token;
  }

  async function request(method, path, query, body) {
    const allowed = method === 'GET' && (path === '/application' || path === '/aspsps' || endpoint.test(path)) ||
      method === 'POST' && ['/auth', '/sessions'].includes(path);
    if (!allowed) throw new AppError('BankExpenses only allows account information requests.');
    const url = new URL(API + path);
    if (query) url.search = new URLSearchParams(query);
    const headers = {authorization: await authorization(), accept: 'application/json'};
    if (body) headers['content-type'] = 'application/json';
    let response;
    try { response = await fetch(url, {method, headers, body: body && JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(20_000)}); }
    catch { throw new AppError('Could not reach Enable Banking securely. Try again later.'); }
    if (response.status >= 300 && response.status < 400) throw new AppError('Enable Banking returned an unexpected redirect. Try again later.');
    const data = await limitedJson(response, 512_000);
    if (response.ok && data && typeof data === 'object' && !Array.isArray(data)) return data;
    if (['EXPIRED_SESSION', 'REVOKED_SESSION', 'CLOSED_SESSION'].includes(data?.error)) throw new AppError('Renew your bank’s read-only approval.');
    if (response.status === 429 || data?.error === 'ASPSP_RATE_LIMIT_EXCEEDED') throw new AppError('Your bank rate limited the request. Try again later.');
    throw new AppError(`Enable Banking returned HTTP ${response.status}. Check the app and consent in its Control Panel.`);
  }

  async function check() {
    const app = await request('GET', '/application');
    if (app.environment !== 'PRODUCTION' || JSON.stringify(app.services) !== '["AIS"]') throw new AppError(scopeError);
    if (app.active !== true) throw new AppError('Activate your application by linking your own bank account in Enable Banking first.');
    if (JSON.stringify(app.redirect_urls) !== JSON.stringify([redirectUrl]))
      throw new AppError('Register only the exact redirect URL shown in Connect bank.');
  }

  async function banks() {
    const {aspsps} = await request('GET', '/aspsps', {country: 'ES', psu_type: 'personal', service: 'AIS'});
    if (!Array.isArray(aspsps)) throw new AppError('Enable Banking returned an invalid bank list.');
    return aspsps.filter(bank => bank?.country === 'ES' && Array.isArray(bank.psu_types) && bank.psu_types.includes('personal') &&
      typeof bank.name === 'string' && bank.name.length > 0 && bank.name.length <= 160 &&
      Number.isSafeInteger(bank.maximum_consent_validity) && bank.maximum_consent_validity > 0);
  }

  return {
    check,
    async banks() { return [...new Set((await banks()).map(bank => bank.name))].sort((a, b) => a.localeCompare(b, 'es')); },
    async start(state, extendedHistory = true, selected = 'ING') {
      const options = await banks();
      const bank = options.find(bank => bank.name === selected) ?? options.find(bank => sameBank(bank.name, selected));
      if (!bank) throw new AppError('Choose an available Spanish bank from the list.');
      const duration = Math.min(bank.maximum_consent_validity, 180 * 86400);
      const {url} = await request('POST', '/auth', null, {
        aspsp: {name: bank.name, country: 'ES'}, psu_type: 'personal', state,
        redirect_url: redirectUrl, access: {
          valid_until: new Date(Date.now() + duration * 1000).toISOString(),
          transactions: true, balances: false, transactions_extended_history: extendedHistory,
        },
      });
      const approval = new URL(url);
      if (!approvalOrigins.has(approval.origin) || !approval.pathname.startsWith('/ais/') || approval.username || approval.password)
        throw new AppError('Enable Banking returned an unexpected approval link.');
      return {url: approval.href, bank: bank.name};
    },
    async finish(code, bank, previous, occupied = new Set()) {
      const session = await request('POST', '/sessions', null, {code});
      if (!sameBank(session.aspsp?.name, bank) || session.aspsp?.country !== 'ES' ||
          session.psu_type !== 'personal' || session.access?.transactions === false)
        throw new AppError('The approved session does not match the selected Spanish bank.');
      const expiry = Date.parse(session.access?.valid_until);
      if (!Number.isFinite(expiry) || expiry <= Date.now()) throw new AppError('The approved session is expired. Connect your bank again.');
      if (!Array.isArray(session.accounts)) throw new AppError('Enable Banking returned an invalid account list.');
      if (!session.accounts.length)
        throw new BankApprovalError('link-account', 'Link this account to the application in Enable Banking before approving it.');
      const accounts = session.accounts.filter(account => typeof account?.identification_hash === 'string' &&
        account.identification_hash && applicationIdPattern.test(account.uid ?? '') &&
        account.usage !== 'ORGA' && [null, undefined, 'EUR', 'XXX'].includes(account.currency) &&
        (!previous || account.identification_hash === previous.account ||
          Array.isArray(account.identification_hashes) && account.identification_hashes.includes(previous.account)));
      const unique = [...new Map(accounts.map(account => [account.identification_hash, account])).values()];
      if (!unique.length) throw new BankApprovalError(previous ? 'wrong-account' : 'no-eligible-account',
        previous ? 'Select the bank account already linked here.' : 'The bank returned no eligible personal EUR accounts.');
      const available = previous ? unique : unique.filter(account => !occupied.has(account.identification_hash) &&
        !(Array.isArray(account.identification_hashes) && account.identification_hashes.some(hash => occupied.has(hash))));
      if (!available.length) throw new BankApprovalError('used-account', 'The approved bank accounts are already linked in BankExpenses.');
      if (available.length > 20 || (previous && available.length !== 1)) throw new AppError('Approve only the spending account you want to use.');
      return available.map((account, index) => {
        const iban = account.account_id?.iban;
        const lastFour = typeof iban === 'string' ? /\d{4}$/.exec(iban)?.[0] : null;
        const hashes = Array.isArray(account.identification_hashes)
          ? account.identification_hashes.filter(value => typeof value === 'string' && value.length <= 256).slice(0, 20) : [];
        return {connection: {account: previous?.account ?? account.identification_hash, uid: account.uid, bank,
          hashes: [account.identification_hash, ...hashes],
          expires: new Date(expiry).toISOString()}, label: lastFour ? `Account ending in ${lastFour}` : `Account ${index + 1}`};
      });
    },
    async transactionDetails(uid, id) {
      if (!applicationIdPattern.test(uid ?? '') || typeof id !== 'string' || !id.trim() ||
          id.length > 512 || /^\.{1,2}$/.test(id)) throw new AppError('The bank returned an invalid transaction detail reference.');
      return request('GET', `/accounts/${uid.toLowerCase()}/transactions/${encodeURIComponent(id)}`);
    },
    async *pages(uid, from, until) {
      if (!applicationIdPattern.test(uid ?? '')) throw new AppError('Connect your bank again to restore access.');
      const query = {transaction_status: 'BOOK', date_from: from};
      if (until) query.date_to = until;
      else query.strategy = 'longest';
      const seen = new Set();
      for (let count = 0; count < 18; count++) {
        const page = await request('GET', `/accounts/${uid.toLowerCase()}/transactions`, query);
        if (!Array.isArray(page.transactions)) throw new AppError('Enable Banking returned invalid transaction data.');
        yield page.transactions;
        const next = page.continuation_key;
        if (!next) return;
        if (typeof next !== 'string' || next.length > 4096 || seen.has(next)) throw new AppError('Enable Banking returned invalid pagination.');
        seen.add(next);
        query.continuation_key = next;
      }
      throw new AppError('The bank response exceeded the page budget. The previous report is still available.');
    },
  };
}

export async function limitedJson(message, limit) {
  if (Number(message.headers.get('content-length')) > limit || !message.body) throw new AppError('A request or response exceeded its size limit.');
  const reader = message.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let text = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      length += value.length;
      if (length > limit) throw new AppError('A request or response exceeded its size limit.');
      text += decoder.decode(value, {stream: true});
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof AppError) throw error;
    throw new AppError('A request or response contained invalid data.');
  } finally { reader.releaseLock(); }
}
