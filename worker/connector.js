import { digest, randomToken } from './auth.js';
import { limitedJson } from './banking.js';
import { collect, importWindow, madrid, mergeTransactions } from './sync.js';
import { AppError, vaultKey } from './vault.js';
import { guestId, workspace } from './workspace.js';

const grantLifetime = 20 * 60_000;
const readerLimit = 1_500_000;
const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/;

export async function grantSync(db, userId) {
  const code = randomToken();
  await db.prepare(`INSERT INTO sync_grants (user_id, token_hash, expires) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, expires = excluded.expires`)
    .bind(userId, await digest(code), Date.now() + grantLifetime).run();
  return {code};
}

export async function connectorRequest(request, env, path) {
  if (request.method !== 'POST' || !env.AUTH_KEY) return {status: 403};
  if (!['/connector/status', '/connector/import'].includes(path)) return {status: 404};
  const code = bearer.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!code) return {status: 403};
  const hash = await digest(code);
  const grant = await env.DB.prepare('SELECT user_id FROM sync_grants WHERE token_hash = ? AND expires > ?')
    .bind(hash, Date.now()).first();
  if (!grant || !guestId.test(grant.user_id)) return {status: 403};
  const store = workspace(env.DB, await vaultKey(env, grant.user_id), grant.user_id);
  if (path === '/connector/status') {
    const state = await store.state();
    return {body: {callback: `${env.APP_ORIGIN}${store.callbackPath}`, lastSync: state.last_sync}};
  }

  const input = await limitedJson(request, readerLimit);
  const {revision, account, applicationId, expires, rows, extendedHistory} = input ?? {};
  const expiry = typeof expires === 'string' ? Date.parse(expires) : NaN;
  if (!(revision === null || typeof revision === 'string' && revision.length <= 32) ||
    typeof account !== 'string' || !account.length || account.length > 512 ||
    typeof applicationId !== 'string' || !guestId.test(applicationId) || !Number.isFinite(expiry) ||
    expiry <= Date.now() || expiry > Date.now() + 180 * 86_400_000 ||
    !Array.isArray(rows) || rows.length > 7500 || typeof extendedHistory !== 'boolean')
    throw new AppError('The connector returned invalid transaction data. Download the latest connector and try again.');

  return store.lease(async token => {
    const state = await store.state();
    if (state.last_sync !== revision) throw new AppError('The workspace changed. Generate a fresh sync code and try again.');
    const previous = await store.read('connection');
    if (previous && (previous.account !== account || previous.applicationId !== applicationId))
      throw new AppError('Use the Enable Banking application and ING account originally linked to this workspace.');
    const consumed = await env.DB.prepare('DELETE FROM sync_grants WHERE user_id = ? AND token_hash = ? AND expires > ?')
      .bind(grant.user_id, hash, Date.now()).run();
    if (!consumed.meta.changes) return {status: 403};
    const {today, from} = importWindow(state.last_sync, {extendedHistory});
    const records = collect(rows, from, today);
    const connection = {account, applicationId, expires: new Date(expiry).toISOString()};
    return {body: await mergeTransactions(store, token, records, from, today, madrid(Date.now()).day,
      extendedHistory, connection)};
  });
}
