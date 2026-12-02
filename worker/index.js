import { limitedJson, sameBank } from './banking.js';
import { bankClient, guestProfile, prepareCertificate, saveApplication } from './bank-profile.js';
import { AppError, vaultKey } from './vault.js';
import { madrid, sync, validMonth } from './sync.js';
import { inviteGuest, passkey, signedIn, signInMode } from './auth.js';
import { workspace } from './workspace.js';
import { categoryRule } from '../public/categories.js';
import { reportRows, reviewCategory, reviewTransfer } from './transfers.js';
import { assets } from './assets.generated.js';

const security = {
  'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};
const json = (body, status = 200) => Response.json(body, {status, headers: security});
const text = (body, status) => new Response(body, {status, headers: {...security, 'content-type': 'text/plain; charset=utf-8'}});
const jump = path => new Response(null, {status: 303, headers: {...security, location: path}});

function page(asset, method, content = asset[1]) {
  return new Response(method === 'HEAD' ? null : content, {
    headers: {...security, 'content-type': `${asset[0]}; charset=utf-8`},
  });
}

async function callback(env, store, url) {
  return store.lease(async () => {
    const pending = await store.read('pending');
    const codes = url.searchParams.getAll('code');
    const states = url.searchParams.getAll('state');
    if (!pending || states.length !== 1 || states[0] !== pending.state || Date.now() - pending.created > 900_000 ||
        codes.length !== 1 || !codes[0] || codes[0].length > 4096 || url.searchParams.has('error'))
      return jump('/?approval=retry');
    await store.clear('pending');
    const client = await bankClient(env, store);
    await client.check();
    const previous = await store.read('connection');
    const accounts = await client.finish(codes[0], pending.bank, previous);
    const extendedHistory = pending.extendedHistory === true;
    if (accounts.length > 1) {
      await store.write('account-selection', {accounts, nonce: crypto.randomUUID(), extendedHistory, created: Date.now()});
      return jump('/?approval=choose');
    }
    await store.write('connection', {...accounts[0].connection, extendedHistory});
    return jump(extendedHistory ? '/?approval=history' : '/?approval=connected');
  });
}

const pendingSelection = async store => {
  const selection = await store.read('account-selection');
  return selection && Date.now() - selection.created <= 900_000 ? selection : null;
};

function selectAccount(store, input) {
  return store.lease(async () => {
    const selection = await pendingSelection(store);
    const account = Number.isSafeInteger(input?.index) && input.index >= 0 ? selection?.accounts[input.index] : null;
    if (!account || input.nonce !== selection.nonce || Date.parse(account.connection.expires) <= Date.now())
      throw new AppError('The account selection expired. Open Connect bank and approve again.');
    const previous = await store.read('connection');
    if (previous && previous.account !== account.connection.account)
      throw new AppError('Use the bank account already linked to this workspace.');
    await store.write('connection', {...account.connection, extendedHistory: selection.extendedHistory});
    await store.clear('account-selection');
    return {extendedHistory: selection.extendedHistory};
  });
}

async function api(request, env, url, userId) {
  const {pathname: path} = url;
  const method = request.method;
  if (method === 'POST' && request.headers.get('origin') !== env.APP_ORIGIN) return text('Invalid request origin.', 403);
  if (!['GET', 'POST'].includes(method)) return text('Method not allowed.', 405);
  const key = await vaultKey(env, userId);
  const store = workspace(env.DB, key, userId);
  if (path.startsWith('/auth/')) {
    return path === store.callbackPath && method === 'GET' ? callback(env, store, url) : text('Access required.', 403);
  }
  if (path === '/api/status' && method === 'GET') {
    const [connection, registry, months, profile, selection] = await Promise.all([
      store.read('connection'), store.state(), store.months(), store.owner ? null : guestProfile(store), pendingSelection(store),
    ]);
    return json({expires: connection?.uid ? connection.expires : null, bank: connection ? connection.bank ?? 'ING' : null,
      lastSync: registry.last_sync, status: registry.status, owner: store.owner, bankReady: store.owner || Boolean(profile?.applicationId),
      selection: selection ? {nonce: selection.nonce, labels: selection.accounts.map(account => account.label)} : null,
      months, callback: `${env.APP_ORIGIN}${store.callbackPath}`});
  }
  if (path === '/api/month' && method === 'GET') {
    const month = url.searchParams.get('month');
    if (!validMonth(month)) throw new AppError('Choose a valid month.');
    const stored = await store.snapshot(month);
    if (url.searchParams.has('revision') && url.searchParams.get('revision') !== stored.last_sync)
      return json({error: 'A new sync finished. Reload the page before downloading the workbook.'}, 409);
    const rows = stored.payload ? await reportRows(store, month, stored.payload) : [];
    return json(rows);
  }
  if (path === '/api/invite' && method === 'POST' && store.owner) return json(await inviteGuest(env.DB, env.APP_ORIGIN));
  if (path === '/api/bank-certificate' && method === 'POST' && !store.owner) return json(await prepareCertificate(store));
  if (path === '/api/bank-application' && method === 'POST' && !store.owner) {
    const input = await limitedJson(request, 512);
    return json(await saveApplication(env, store, input?.applicationId));
  }
  if (path === '/api/banks' && method === 'GET') {
    const client = await bankClient(env, store);
    await client.check();
    const previous = await store.read('connection');
    const options = await client.banks();
    return json({banks: previous ? options.filter(name => sameBank(name, previous.bank ?? 'ING')) : options});
  }
  if (path === '/api/connect' && method === 'POST') {
    const input = request.body ? await limitedJson(request, 512) : {};
    return store.lease(async () => {
      const previous = await store.read('connection');
      const selected = input?.bank ?? previous?.bank ?? 'ING';
      if (typeof selected !== 'string' || selected.length > 160 || !selected ||
          (previous && !sameBank(selected, previous.bank ?? 'ING')))
        throw new AppError('Choose the Spanish bank associated with this workspace.');
      const client = await bankClient(env, store);
      await client.check();
      const state = crypto.randomUUID();
      const {url, bank} = await client.start(state, true, selected);
      await store.clear('account-selection');
      await store.write('pending', {state, bank, extendedHistory: true, created: Date.now()});
      return json({url});
    });
  }
  if (path === '/api/bank-account' && method === 'POST')
    return json(await selectAccount(store, await limitedJson(request, 512)));
  if (path === '/api/sync' && method === 'POST') {
    const input = request.body ? await limitedJson(request, 512) : {};
    return json(await sync(env, key, null, () => bankClient(env, store), {
      refreshHistory: input?.refreshHistory === true, extendedHistory: input?.extendedHistory === true,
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
      if (path.startsWith('/auth/passkey/')) {
        const {status, cookies, body} = await passkey(request, env, path);
        const response = status ? json({error: 'Passkey sign-in could not be completed.'}, status)
          : body ? json(body) : new Response(null, {status: 204, headers: security});
        for (const header of cookies ?? []) response.headers.append('set-cookie', header);
        return response;
      }
      if (read && ['/styles.css', '/signin.js', '/privacy.html'].includes(path)) return page(assets.get(path), method);
      if (!env.AUTH_KEY) return text('Access required.', 403);
      const userId = await signedIn(request, env);
      if (!userId) {
        if (path !== '/' || !read) return text('Access required.', 403);
        const asset = assets.get('/signin.html');
        return page(asset, method, asset[1].replace('data-mode="locked"', `data-mode="${await signInMode(env)}"`));
      }
      if (path.startsWith('/api/') || path.startsWith('/auth/')) return await api(request, env, url, userId);
      if (!read) return text('Method not allowed.', 405);
      const asset = assets.get(path);
      return asset && path !== '/signin.html' ? page(asset, method) : text('Not found.', 404);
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
