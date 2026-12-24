import { BankApprovalError, limitedJson, sameBank } from './banking.js';
import { assignBankAccounts, bankAssignments, finishBankApproval, startBankApproval } from './bank-connect.js';
import { bankClient, guestProfile, prepareCertificate, saveApplication } from './bank-profile.js';
import { AppError, vaultKey } from './vault.js';
import { madrid, sync, validMonth } from './sync.js';
import { googleOnly, inviteGuest, passkey, signedIn, signInMode } from './auth.js';
import { googleAuth, googleLinkFailure, googleMode } from './google-auth.js';
import { bizumMatches, reviewBizum } from './bizum.js';
import { assignmentWorkspaces, createWorkspace, guestId, listWorkspaces, otherWorkspaceAccounts, ownedWorkspace, renameWorkspace, workspace } from './workspace.js';
import { categoryRule } from '../public/categories.js';
import { isPaypalBank } from '../public/transaction-text.js';
import { reportRows, reviewCategory, reviewTransfer } from './transfers.js';
import { checkTransferConcepts, importTransferConcepts } from './transfer-concepts.js';
import { attachPaypalPurchases, paypalBreakdown, paypalMonthlyRules, paypalWalletReceipts, reviewPaypal } from './paypal.js';
import { finishGmailHistory, gmailClientId, gmailHistoryStatus, importPurchaseReceipts, readPurchaseReceipts, receiptInbox, receiveResendEmail, setReceiptInbox } from './receipt-inbox.js';
import { matchEmailReceipts, matchInsuranceReceipts } from './receipt-matches.js';
import { assets } from './assets.generated.js';

const security = {
  'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};
const json = (body, status = 200) => Response.json(body, {status, headers: security});
const text = (body, status) => new Response(body, {status, headers: {...security, 'content-type': 'text/plain; charset=utf-8'}});
const jump = path => new Response(null, {status: 303, headers: {...security, location: path}});
const gmailPageHeaders = {
  'cross-origin-opener-policy': 'same-origin-allow-popups',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'content-security-policy': security['content-security-policy']
    .replace("script-src 'self'", "script-src 'self' https://accounts.google.com/gsi/client")
    .replace("style-src 'self'", "style-src 'self' https://accounts.google.com/gsi/style")
    .replace("connect-src 'self'", "connect-src 'self' https://accounts.google.com/gsi/ https://gmail.googleapis.com") +
    '; frame-src https://accounts.google.com/gsi/',
};
const gmailFrameHeaders = {...gmailPageHeaders,
  'content-security-policy': gmailPageHeaders['content-security-policy'].replace("frame-ancestors 'none'", "frame-ancestors 'self'")};
const dashboardFrameHeaders = {
  'content-security-policy': `${security['content-security-policy']}; frame-src 'self'`,
  'cross-origin-opener-policy': 'same-origin-allow-popups',
};

function page(asset, method, content = asset[1], headers = {}) {
  return new Response(method === 'HEAD' ? null : content, {
    headers: {...security, ...headers, 'content-type': `${asset[0]}; charset=utf-8`},
  });
}

function approval(store, outcome) {
  const params = new URLSearchParams({approval: outcome});
  if (store.accountId) params.set('workspace', store.accountId);
  return jump(`/?${params}`);
}

// Serialize new account assignments across the workspaces of one sign-in.
const withAccountLease = (primary, store, action) =>
  primary === store ? store.lease(action) : primary.lease(() => store.lease(action));

async function callback(env, primary, store, url, userId) {
  return withAccountLease(primary, store, async () => {
    const pending = await store.read('pending');
    const codes = url.searchParams.getAll('code');
    const states = url.searchParams.getAll('state');
    if (!pending || states.length !== 1 || states[0] !== pending.state || Date.now() - pending.created > 900_000 ||
        codes.length !== 1 || !codes[0] || codes[0].length > 4096 || url.searchParams.has('error'))
      return approval(store, 'retry');
    await store.clear('pending');
    const client = await bankClient(env, primary);
    await client.check();
    const previous = await store.read('connection');
    const occupied = previous ? undefined : await otherWorkspaceAccounts(env, userId, store.accountId);
    const accounts = await client.finish(codes[0], pending.bank, previous, occupied);
    const extendedHistory = pending.extendedHistory === true;
    if (accounts.length > 1) {
      await store.write('account-selection', {accounts, nonce: crypto.randomUUID(), extendedHistory, created: Date.now()});
      return approval(store, 'choose');
    }
    await store.write('connection', {...accounts[0].connection, extendedHistory});
    return approval(store, extendedHistory ? 'history' : 'connected');
  });
}

const pendingSelection = async store => {
  const selection = await store.read('account-selection');
  return selection && Date.now() - selection.created <= 900_000 ? selection : null;
};

function selectAccount(env, primary, store, userId, input) {
  return withAccountLease(primary, store, async () => {
    const selection = await pendingSelection(store);
    const account = Number.isSafeInteger(input?.index) && input.index >= 0 ? selection?.accounts[input.index] : null;
    if (!account || input.nonce !== selection.nonce || Date.parse(account.connection.expires) <= Date.now())
      throw new AppError('The account selection expired. Open Connect bank and approve again.');
    const previous = await store.read('connection');
    if (previous && previous.account !== account.connection.account)
      throw new AppError('Choose the bank account already linked here.');
    if (!previous) {
      const occupied = await otherWorkspaceAccounts(env, userId, store.accountId);
      if ([account.connection.account, ...(account.connection.hashes ?? [])].some(hash => occupied.has(hash)))
        throw new AppError('You already use that bank account in BankExpenses. Select a different one.');
    }
    await store.write('connection', {...account.connection, extendedHistory: selection.extendedHistory});
    await store.clear('account-selection');
    return {extendedHistory: selection.extendedHistory};
  });
}

async function api(request, env, url, userId) {
  const scopedRoute = /^\/api\/workspace\/([^/]+)\/([a-z-]+)$/.exec(url.pathname);
  const path = scopedRoute ? `/api/${scopedRoute[2]}` : url.pathname;
  const method = request.method;
  if (method === 'POST' && request.headers.get('origin') !== env.APP_ORIGIN) return text('Invalid request origin.', 403);
  if (!['GET', 'POST'].includes(method)) return text('Method not allowed.', 405);
  if (url.pathname === '/api/workspaces' && method === 'POST') {
    const input = await limitedJson(request, 512);
    return json(await createWorkspace(env.DB, userId, input?.name));
  }
  const primaryKey = await vaultKey(env, userId);
  const primary = workspace(env.DB, primaryKey, userId);
  if (url.pathname === '/api/receipt-inbox') {
    if (method === 'GET') return json(await receiptInbox(env, primary));
    const input = await limitedJson(request, 128);
    if (typeof input?.enabled !== 'boolean') throw new AppError('Choose whether to receive purchase receipts.');
    return json(await setReceiptInbox(env, primary, userId, input.enabled));
  }
  if (url.pathname === '/api/gmail-history') {
    const configured = gmailClientId(env, primary.owner);
    const connectedAccount = configured && (await assignmentWorkspaces(env, primary, userId)).find(slot => slot.connection?.uid);
    if (!connectedAccount) return method === 'GET' ? json({clientId: null, state: null}) : text('Access required.', 403);
    if (method === 'GET') return json({...await gmailHistoryStatus(env, primary), workspace: connectedAccount.id});
    const input = await limitedJson(request, 256_000);
    if (input?.action === 'save') return json(await importPurchaseReceipts(env, primary, input.receipts));
    return json(await finishGmailHistory(primary, input));
  }
  if (path.startsWith('/auth/')) {
    if (path !== primary.callbackPath || method !== 'GET') return text('Access required.', 403);
    const state = url.searchParams.get('state') ?? '';
    const parts = state.split('.');
    if (parts.length === 2 && parts[0] === 'bank' && guestId.test(parts[1])) {
      try {
        const {outcome, returnId} = await finishBankApproval(env, primary, url);
        return approval({accountId: returnId}, outcome);
      } catch { return approval(primary, 'retry'); }
    }
    let target = primary;
    if (parts.length === 2 && parts.every(part => guestId.test(part))) {
      const scope = await ownedWorkspace(env.DB, userId, parts[0]);
      target = workspace(env.DB, await vaultKey(env, scope), scope);
    }
    try { return await callback(env, primary, target, url, userId); }
    catch (error) { return approval(target, error instanceof BankApprovalError ? error.outcome : 'retry'); }
  }
  const scope = scopedRoute ? await ownedWorkspace(env.DB, userId, scopedRoute[1]) : userId;
  const key = scope === userId ? primaryKey : await vaultKey(env, scope);
  const store = scope === userId ? primary : workspace(env.DB, key, scope);
  if (path === '/api/workspace-name' && method === 'POST') {
    const input = await limitedJson(request, 512);
    return json(await renameWorkspace(env.DB, userId, store.accountId, input?.name));
  }
  if (path === '/api/status' && method === 'GET') {
    const [connection, registry, months, profile, selection, workspaces] = await Promise.all([
      store.read('connection'), store.state(), store.months(), primary.owner ? null : guestProfile(primary), pendingSelection(store),
      listWorkspaces(env.DB, userId),
    ]);
    return json({expires: connection?.uid ? connection.expires : null, bank: connection ? connection.bank ?? 'ING' : null,
      extendedHistory: connection?.extendedHistory === true,
      lastSync: registry.last_sync, status: registry.status, owner: primary.owner, canInvite: primary.owner && !googleOnly(env),
      bankReady: primary.owner || Boolean(profile?.applicationId),
      selection: selection ? {nonce: selection.nonce, labels: selection.accounts.map(account => account.label)} : null,
      months, workspaces, callback: `${env.APP_ORIGIN}${primary.callbackPath}`});
  }
  if (path === '/api/month' && method === 'GET') {
    const month = url.searchParams.get('month');
    if (!validMonth(month)) throw new AppError('Choose a valid month.');
    const [stored, connection] = await Promise.all([store.snapshot(month), store.read('connection')]);
    if (url.searchParams.has('revision') && url.searchParams.get('revision') !== stored.last_sync)
      return json({error: 'A new sync finished. Reload the page before downloading the workbook.'}, 409);
    if (!stored.payload) return json([]);
    const paypalWallet = isPaypalBank(connection?.bank);
    const [rules, receipts] = await Promise.all([paypalWallet ? store.read(paypalMonthlyRules, []) : [], readPurchaseReceipts(primary, month)]);
    const walletFallback = paypalWallet && receipts.some(receipt => receipt.source === 'PayPal') &&
      (await assignmentWorkspaces(env, primary, userId)).filter(slot => isPaypalBank(slot.connection?.bank)).length === 1;
    const rows = await reportRows(store, month, stored.payload, async (entries, decisions) => {
      const emailMatches = matchEmailReceipts(entries, receipts, walletFallback);
      if (paypalWallet) return new Map([...paypalWalletReceipts(entries, rules, emailMatches)].map(([id, paypal]) => [id, {paypal}]));
      for (const [id, insurance] of await matchInsuranceReceipts(env, primary, userId, store, month, entries, receipts, decisions)) {
        if (!emailMatches.has(id)) emailMatches.set(id, insurance);
      }
      const evidence = new Map([...emailMatches].map(([id, {source, merchant, description}]) => [id, {receipt: {source, merchant, description}}]));
      const {matches} = await bizumMatches(store, month, entries);
      for (const [id, {matched, automatic, candidates}] of matches) {
        evidence.set(id, {...evidence.get(id), reimbursement: {matched, automatic, candidates: matched ? [] : candidates}});
      }
      return evidence;
    });
    return json(paypalWallet ? rows : await attachPaypalPurchases(env, primary, userId, store, month, stored, rows, receipts));
  }
  if (path === '/api/paypal-breakdown' && method === 'GET') {
    const month = url.searchParams.get('month');
    const revision = url.searchParams.get('revision') ?? undefined;
    if (!validMonth(month)) throw new AppError('Choose a valid month.');
    return json(await paypalBreakdown(env, primary, userId, store, month, revision, url.searchParams.get('summary') === '1'));
  }
  if (path === '/api/bizum-review' && method === 'POST') {
    const input = await limitedJson(request, 512);
    if (!validMonth(input?.month) || typeof input.revision !== 'string' || input.revision.length > 32 ||
        !Number.isSafeInteger(input.index) || input.index < 0 || typeof input.token !== 'string' || !/^[a-f0-9]{64}$/.test(input.token) ||
        !['confirm', 'dismiss', 'undo'].includes(input.action) || isPaypalBank((await store.read('connection'))?.bank))
      throw new AppError('Choose a Bizum reimbursement to review.');
    return json(await reviewBizum(store, input));
  }
  if (path === '/api/paypal-review' && method === 'POST') {
    const input = await limitedJson(request, 1024);
    const isToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    const isReceipt = input?.choice === 'receipt' && isToken(input.receiptToken) &&
      (input.rememberMonthly === undefined || typeof input.rememberMonthly === 'boolean') &&
      typeof input.receiptName === 'string' && input.receiptName.length <= 100 && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(input.receiptName);
    if (!validMonth(input?.month) || typeof input.revision !== 'string' || input.revision.length > 32 ||
        !Number.isSafeInteger(input.index) || input.index < 0 ||
        !(input.choice === null || input.choice === 'reset' || isToken(input.choice) || isReceipt))
      throw new AppError('Choose a PayPal charge and a match.');
    return json(await reviewPaypal(env, primary, userId, store, input));
  }
  if (path === '/api/invite' && method === 'POST' && primary.owner && !googleOnly(env))
    return json(await inviteGuest(env.DB, env.APP_ORIGIN));
  if (path === '/api/bank-certificate' && method === 'POST' && !primary.owner) return json(await prepareCertificate(primary));
  if (path === '/api/bank-application' && method === 'POST' && !primary.owner) {
    const input = await limitedJson(request, 512);
    return json(await saveApplication(env, primary, input?.applicationId));
  }
  if (path === '/api/banks' && method === 'GET') {
    const client = await bankClient(env, primary);
    await client.check();
    const previous = url.searchParams.get('all') === '1' ? null : await store.read('connection');
    const options = await client.banks();
    return json({banks: previous ? options.filter(name => sameBank(name, previous.bank ?? 'ING')) : options});
  }
  if (path === '/api/connect' && method === 'POST') {
    const input = request.body ? await limitedJson(request, 512) : {};
    if (input?.bankFirst === true) {
      if (typeof input.bank !== 'string' || !input.bank || input.bank.length > 160)
        throw new AppError('Choose a Spanish bank from the list.');
      return json(await startBankApproval(env, primary, input.bank, store.accountId));
    }
    return store.lease(async () => {
      const previous = await store.read('connection');
      const selected = input?.bank ?? previous?.bank ?? 'ING';
      if (typeof selected !== 'string' || selected.length > 160 || !selected ||
          (previous && !sameBank(selected, previous.bank ?? 'ING')))
        throw new AppError('Choose the Spanish bank already linked here.');
      const client = await bankClient(env, primary);
      await client.check();
      const nonce = crypto.randomUUID();
      const state = store.accountId ? `${store.accountId}.${nonce}` : nonce;
      const {url, bank} = await client.start(state, true, selected);
      await store.clear('account-selection');
      await store.write('pending', {state, bank, extendedHistory: true, created: Date.now()});
      return json({url});
    });
  }
  if (path === '/api/bank-account' && method === 'POST')
    return json(await selectAccount(env, primary, store, userId, await limitedJson(request, 512)));
  if (path === '/api/bank-assignments')
    return json(method === 'GET' ? await bankAssignments(env, primary, userId) :
      await assignBankAccounts(env, primary, userId, await limitedJson(request, 4096)));
  if (path === '/api/sync-targets' && method === 'GET') {
    const accounts = await assignmentWorkspaces(env, primary, userId);
    const current = accounts.find(account => account.id === store.accountId);
    if (!current?.connection?.uid) return json({targets: []});
    const currentIsWallet = isPaypalBank(current.connection.bank);
    const related = accounts.filter(account => account.connection?.uid && isPaypalBank(account.connection.bank) !== currentIsWallet);
    const gmail = await gmailHistoryStatus(env, primary);
    return json({targets: [current, ...related].map(({id, name, history, connection}) => ({
      id, name, bank: connection.bank ?? 'ING', extendedHistory: !history && connection.extendedHistory === true,
    })), ...(gmail?.clientId ? {gmailHistory: gmail.state ?? {status: 'available'}} : {})});
  }
  if (path === '/api/sync' && method === 'POST') {
    const input = request.body ? await limitedJson(request, 512) : {};
    return json(await sync(env, key, null, () => bankClient(env, primary), {
      refreshHistory: input?.refreshHistory === true, extendedHistory: input?.extendedHistory === true,
      paypalMonth: typeof input?.paypalMonth === 'string' && validMonth(input.paypalMonth) ? input.paypalMonth : undefined,
      paypalHistory: input?.paypalHistory === true,
    }, store));
  }
  if ((path === '/api/transfer-review' || path === '/api/category-review') && method === 'POST') {
    const input = await limitedJson(request, 512);
    if (!validMonth(input?.month) || typeof input.revision !== 'string' || input.revision.length > 32 ||
        !Number.isSafeInteger(input.index) || input.index < 0) throw new AppError('Choose a transaction in this month.');
    if (path === '/api/category-review') {
      if (input.category !== null && !categoryRule(input.category)) throw new AppError('Choose a category from the list.');
      return json(await reviewCategory(store, input));
    }
    if (![null, true, false].includes(input.decision)) throw new AppError('Choose a transfer decision.');
    return json(await reviewTransfer(store, input));
  }
  if (path === '/api/transfer-concepts' && method === 'POST') {
    const input = await limitedJson(request, 512);
    if (!validMonth(input?.month) || typeof input.revision !== 'string' || input.revision.length > 32 ||
        (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0)))
      throw new AppError('Choose an imported month.');
    return json(await checkTransferConcepts(store, input, () => bankClient(env, primary)));
  }
  if (path === '/api/transfer-concept-import' && method === 'POST') {
    const input = await limitedJson(request, 192_000);
    if (!validMonth(input?.month) || typeof input.revision !== 'string' || input.revision.length > 32)
      throw new AppError('Choose an imported month.');
    return json(await importTransferConcepts(store, input));
  }
  if (path === '/api/nightly' && method === 'POST' && store.owner && env.ENABLE_NIGHTLY_SYNC === 'true') {
    const {enabled} = await limitedJson(request, 512);
    if (typeof enabled !== 'boolean') throw new AppError('Choose whether to enable nightly updates.');
    if (enabled) {
      const connection = await store.read('connection');
      const state = await env.DB.prepare('SELECT last_sync FROM sync_state WHERE id = 1').first();
      if (!connection || Date.parse(connection.expires) <= Date.now() || !state.last_sync)
        throw new AppError('Connect your bank and complete a successful sync first.');
    }
    await env.DB.prepare('UPDATE sync_state SET nightly = ? WHERE id = 1').bind(Number(enabled)).run();
    return json({message: enabled ? 'Nightly updates enabled at 01:00 Madrid time.' : 'Nightly updates paused.'});
  }
  return text('Not found.', 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin !== env.APP_ORIGIN) return text('Access required.', 403);
    const path = url.pathname;
    const method = request.method;
    const read = method === 'GET' || method === 'HEAD';
    try {
      if (path === '/webhooks/resend-receipts') {
        const {status, detail} = method === 'POST' ? await receiveResendEmail(request, env) : {status: 405};
        return detail ? text(detail, status) : new Response(null, {status, headers: security});
      }
      if (path === '/auth/logout' || path.startsWith('/auth/passkey/')) {
        const {status, cookies, body} = await passkey(request, env, path);
        const error = path.endsWith('/logout') ? 'Sign-out could not be completed.' : 'Passkey sign-in could not be completed.';
        const response = status === 404 && googleOnly(env) ? text('Not found.', 404) : status ? json({error}, status)
          : body ? json(body) : new Response(null, {status: 204, headers: security});
        for (const header of cookies ?? []) response.headers.append('set-cookie', header);
        return response;
      }
      if (path.startsWith('/auth/google/')) {
        const {status, cookies, body, location, authorizationUrl} = await googleAuth(request, env, url);
        let response;
        if (authorizationUrl) {
          const asset = assets.get('/google-link.html');
          const content = asset[1].replace('__GOOGLE_URL__', authorizationUrl.replaceAll('&', '&amp;'));
          response = page(asset, method, content);
        } else {
          response = location ? jump(location) : status ? json({error: 'Google sign-in could not be completed.'}, status) : json(body);
        }
        for (const header of cookies ?? []) response.headers.append('set-cookie', header);
        return response;
      }
      if (read && ['/styles.css', '/signin.js', '/privacy.html'].includes(path)) return page(assets.get(path), method);
      if (!env.AUTH_KEY) return text('Access required.', 403);
      const userId = await signedIn(request, env);
      if (!userId) {
        if (path !== '/' || !read) return text('Access required.', 403);
        const asset = assets.get('/signin.html');
        const mode = googleOnly(env) ? 'google' : await signInMode(env);
        let content = asset[1].replace('data-mode="locked"', `data-mode="${mode}"`);
        if (mode === 'google') content = content.replace(/\s*<form id="passkey" hidden>[\s\S]*?<\/form>/, '');
        if ((mode === 'login' || mode === 'google') && await googleMode(env) === 'login')
          content = content.replace('id="google-start" hidden', 'id="google-start"');
        return page(asset, method, content);
      }
      if (path.startsWith('/api/') || path.startsWith('/auth/')) return await api(request, env, url, userId);
      if (!read) return text('Method not allowed.', 405);
      if (path === '/' && url.searchParams.has('workspace')) {
        try {
          const ids = url.searchParams.getAll('workspace');
          await ownedWorkspace(env.DB, userId, ids.length === 1 ? ids[0] : null);
        } catch { return jump('/'); }
      }
      const asset = assets.get(path);
      const dashboardHeaders = path === '/' && gmailClientId(env, userId === 'owner') ? dashboardFrameHeaders : {};
      if (path === '/' && userId === 'owner') {
        const mode = await googleMode(env);
        const outcome = url.searchParams.get('google');
        let content = asset[1];
        if (mode === 'link') content = content.replace('id="google-link-owner" hidden', 'id="google-link-owner"');
        if (mode === 'login' && outcome === 'linked')
          content = content.replace('id="google-linked" hidden', 'id="google-linked"');
        if (mode === 'link' && outcome === 'retry')
          content = content.replace('id="google-link-failed" hidden', 'id="google-link-failed"')
            .replace('Try again in your regular browser.', googleLinkFailure(url.searchParams.get('issue')));
        // The native linking form needs its Origin header for the same-origin check.
        return page(asset, method, content, mode === 'link' ? {...dashboardHeaders, 'referrer-policy': 'same-origin'} : dashboardHeaders);
      }
      if (path === '/gmail-connect.html') {
        if (!gmailClientId(env, userId === 'owner')) return text('Not found.', 404);
        const embedded = url.searchParams.get('embedded') === '1';
        const content = embedded ? asset[1].replace('data-gmail-embedded="false"', 'data-gmail-embedded="true"') : asset[1];
        return page(asset, method, content, embedded ? gmailFrameHeaders : gmailPageHeaders);
      }
      if (path === '/') return page(asset, method, asset[1], dashboardHeaders);
      return asset && !['/signin.html', '/google-link.html'].includes(path) ? page(asset, method) : text('Not found.', 404);
    } catch (error) {
      if (url.pathname === '/auth/callback' || url.pathname.startsWith('/auth/bank/')) return jump('/?approval=retry');
      return json({error: error instanceof AppError ? error.message : 'BankExpenses could not finish this action.'}, error instanceof AppError ? 400 : 500);
    }
  },
  async scheduled(controller, env) {
    if (env.ENABLE_NIGHTLY_SYNC !== 'true') return;
    if (madrid(controller.scheduledTime).hour !== 1) return;
    // Expose only a fixed job error in Cloudflare's invocation status.
    try { await sync(env, await vaultKey(env), controller.scheduledTime); }
    catch { throw new Error('Scheduled bank sync did not complete. Check BankExpenses for status.'); }
  },
};
