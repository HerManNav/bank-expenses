import { banking, limitedJson } from './banking.js';
import { AppError, lease, readVault, vaultKey, writeVault } from './vault.js';
import { madrid, sync, validMonth } from './sync.js';
import { passkey, signedIn, signInMode } from './auth.js';
import { categoryRule } from '../public/spending.js';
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

async function callback(env, key, url) {
  return lease(env.DB, async () => {
    const pending = await readVault(env.DB, key, 'pending');
    const codes = url.searchParams.getAll('code');
    const states = url.searchParams.getAll('state');
    if (!pending || states.length !== 1 || states[0] !== pending.state || Date.now() - pending.created > 900_000 ||
        codes.length !== 1 || !codes[0] || codes[0].length > 4096 || url.searchParams.has('error'))
      return jump('/?approval=retry');
    await env.DB.prepare('DELETE FROM vault WHERE name = ?').bind('pending').run();
    const client = await banking(env);
    await client.check();
    const previous = await readVault(env.DB, key, 'connection');
    const connection = await client.finish(codes[0], pending.bank, previous);
    const extendedHistory = pending.extendedHistory === true;
    await writeVault(env.DB, key, 'connection', {...connection, extendedHistory});
    return jump(extendedHistory ? '/?approval=history' : '/?approval=connected');
  });
}

async function api(request, env, url) {
  const {pathname: path} = url;
  const method = request.method;
  if (method === 'POST' && request.headers.get('origin') !== env.APP_ORIGIN) return text('Invalid request origin.', 403);
  if (!['GET', 'POST'].includes(method)) return text('Method not allowed.', 405);
  const key = await vaultKey(env);
  if (path === '/auth/callback' && method === 'GET') return callback(env, key, url);
  if (path === '/api/status' && method === 'GET') {
    const [connection, registry, months] = await Promise.all([
      readVault(env.DB, key, 'connection'),
      env.DB.prepare('SELECT last_sync, status, nightly FROM sync_state WHERE id = 1').first(),
      env.DB.prepare('SELECT month FROM months ORDER BY month DESC').all(),
    ]);
    return json({expires: connection?.expires ?? null, lastSync: registry.last_sync, status: registry.status,
      nightly: Boolean(registry.nightly), months: months.results.map(item => item.month),
      callback: `${env.APP_ORIGIN}/auth/callback`});
  }
  if (path === '/api/month' && method === 'GET') {
    const month = url.searchParams.get('month');
    if (!validMonth(month)) throw new AppError('Choose a valid month.');
    const stored = await env.DB.prepare('SELECT s.last_sync, m.payload FROM sync_state s LEFT JOIN months m ON m.month = ? WHERE s.id = 1')
      .bind(month).first();
    if (url.searchParams.has('revision') && url.searchParams.get('revision') !== stored.last_sync)
      return json({error: 'A new sync finished. Reload the page before downloading the workbook.'}, 409);
    const rows = stored.payload ? await reportRows(env.DB, key, month, stored.payload) : [];
    return json(rows);
  }
  if (path === '/api/connect' && method === 'POST') {
    const input = request.body ? await limitedJson(request, 512) : {};
    const extendedHistory = input?.extendedHistory === true;
    return lease(env.DB, async () => {
      const client = await banking(env);
      await client.check();
      const state = crypto.randomUUID();
      const {url, bank} = await client.start(state, extendedHistory);
      await writeVault(env.DB, key, 'pending', {state, bank, extendedHistory, created: Date.now()});
      return json({url});
    });
  }
  if (path === '/api/sync' && method === 'POST') {
    const input = request.body ? await limitedJson(request, 512) : {};
    return json(await sync(env, key, null, banking, {
      refreshHistory: input?.refreshHistory === true, extendedHistory: input?.extendedHistory === true,
    }));
  }
  if ((path === '/api/transfer-review' || path === '/api/category-review') && method === 'POST') {
    const input = await limitedJson(request, 512);
    if (!validMonth(input?.month) || typeof input.revision !== 'string' || input.revision.length > 32 ||
        !Number.isSafeInteger(input.index) || input.index < 0) throw new AppError('Choose a transaction in this month.');
    if (path === '/api/category-review') {
      if (input.category !== null && !categoryRule(input.category)) throw new AppError('Choose a category from the list.');
      return json(await reviewCategory(env.DB, key, input));
    }
    if (![null, true, false].includes(input.decision)) throw new AppError('Choose a transfer decision.');
    return json(await reviewTransfer(env.DB, key, input));
  }
  if (path === '/api/nightly' && method === 'POST') {
    const {enabled} = await limitedJson(request, 512);
    if (typeof enabled !== 'boolean') throw new AppError('Choose whether to enable nightly updates.');
    if (enabled) {
      const connection = await readVault(env.DB, key, 'connection');
      const state = await env.DB.prepare('SELECT last_sync FROM sync_state WHERE id = 1').first();
      if (!connection || Date.parse(connection.expires) <= Date.now() || !state.last_sync)
        throw new AppError('Connect ING and complete a successful sync first.');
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
      if (!await signedIn(request, env)) {
        if (path !== '/' || !read) return text('Access required.', 403);
        const asset = assets.get('/signin.html');
        return page(asset, method, asset[1].replace('data-mode="locked"', `data-mode="${await signInMode(env)}"`));
      }
      if (path.startsWith('/api/') || path === '/auth/callback') return await api(request, env, url);
      if (!read) return text('Method not allowed.', 405);
      const asset = assets.get(path);
      return asset && path !== '/signin.html' ? page(asset, method) : text('Not found.', 404);
    } catch (error) {
      if (url.pathname === '/auth/callback') return jump('/?approval=retry');
      return json({error: error instanceof AppError ? error.message : 'BankExpenses could not finish this action.'}, error instanceof AppError ? 400 : 500);
    }
  },
  async scheduled(controller, env) {
    if (madrid(controller.scheduledTime).hour !== 1) return;
    // Expose only a fixed job error in Cloudflare's invocation status.
    try { await sync(env, await vaultKey(env), controller.scheduledTime); }
    catch { throw new Error('Scheduled bank sync did not complete. Check BankExpenses for status.'); }
  },
};
