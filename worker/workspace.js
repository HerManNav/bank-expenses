import { AppError, lease, readVault, seal, unseal, vaultKey, vaultWrite, writeVault } from './vault.js';

export const guestId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const accountPrefix = 'workspace:';
const mainAccountName = 'Main account';
const mainWorkspaceId = userId => `main:${userId}`;

export function workspace(db, key, scope = 'owner') {
  const owner = scope === 'owner';
  const additional = scope.startsWith(accountPrefix);
  const id = owner ? 1 : additional ? scope.slice(accountPrefix.length) : scope;
  if (!owner && !guestId.test(id)) throw new AppError('Invalid account.');
  const prefix = owner ? '' : additional ? `${scope}:` : `guest:${id}:`;
  const table = owner ? 'sync_state' : additional ? 'account_workspaces' : 'guest_sync_state';
  const activeLease = `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND lease = ?)`;
  const monthKey = month => `${prefix}${month}`;
  const vaultName = name => `${prefix}${name}`;
  const remove = name => db.prepare('DELETE FROM vault WHERE name = ?').bind(vaultName(name));

  return {
    owner,
    accountId: additional ? id : '',
    callbackPath: additional ? null : owner ? '/auth/callback' : `/auth/bank/${id}`,
    read: (name, fallback) => readVault(db, key, vaultName(name), fallback),
    async readSeries(series, from, to) {
      const {results} = await db.prepare('SELECT name, payload FROM vault WHERE name BETWEEN ? AND ?')
        .bind(vaultName(series + from), vaultName(series + to)).all();
      return Promise.all(results.map(({name, payload}) => unseal(key, `vault:${name}`, payload)));
    },
    write: (name, value) => writeVault(db, key, vaultName(name), value),
    put: (name, value) => vaultWrite(db, key, vaultName(name), value),
    remove,
    clear: name => remove(name).run(),
    lease: action => lease(db, action, {table, id}),
    state: () => db.prepare(`SELECT last_sync, last_day, status${owner ? ', nightly' : ''} FROM ${table} WHERE id = ?`).bind(id).first(),
    async months() {
      const {results} = await db.prepare('SELECT month FROM months WHERE month BETWEEN ? AND ? ORDER BY month DESC')
        .bind(monthKey('0000-01'), monthKey('9999-12')).all();
      return results.map(row => row.month.slice(prefix.length));
    },
    snapshot: month => db.prepare(`SELECT s.last_sync, m.payload FROM ${table} s LEFT JOIN months m ON m.month = ? WHERE s.id = ?`)
      .bind(monthKey(month), id).first(),
    decode: (month, payload) => unseal(key, `month:${monthKey(month)}`, payload),
    async readRange(from, to) {
      const {results} = await db.prepare('SELECT month, payload FROM months WHERE month BETWEEN ? AND ?')
        .bind(monthKey(from), monthKey(to)).all();
      return new Map(await Promise.all(results.map(async ({month, payload}) =>
        [month.slice(prefix.length), new Map(await unseal(key, `month:${month}`, payload))])));
    },
    async replaceMonth(month, entries, token, vaultUpdate) {
      const slot = monthKey(month);
      const payload = await seal(key, `month:${slot}`, entries);
      const update = db.prepare(`UPDATE months SET payload = ? WHERE month = ? AND ${activeLease}`).bind(payload, slot, id, token);
      let result;
      if (vaultUpdate) {
        const name = vaultName(vaultUpdate.name);
        const value = await seal(key, `vault:${name}`, vaultUpdate.value);
        const save = db.prepare(`INSERT INTO vault SELECT ?, ? WHERE ${activeLease} AND EXISTS (SELECT 1 FROM months WHERE month = ?)
          ON CONFLICT(name) DO UPDATE SET payload = excluded.payload`).bind(name, value, id, token, slot);
        [result] = await db.batch([update, save]);
      } else result = await update.run();
      if (!result.meta.changes) throw new AppError('The review window ended. Reload the page and try again.');
    },
    async commit(months, token, lastSync, day, status) {
      const writes = await Promise.all([...months].map(async ([month, entries]) => {
        const slot = monthKey(month);
        if (!entries.size) return db.prepare(`DELETE FROM months WHERE month = ? AND ${activeLease}`).bind(slot, id, token);
        const payload = await seal(key, `month:${slot}`, [...entries]);
        return db.prepare(`INSERT INTO months SELECT ?, ? WHERE ${activeLease}
          ON CONFLICT(month) DO UPDATE SET payload = excluded.payload`).bind(slot, payload, id, token);
      }));
      const results = await db.batch([...writes, db.prepare(
        `UPDATE ${table} SET last_sync = ?, last_day = ?, status = ? WHERE id = ? AND lease = ?`,
      ).bind(lastSync, day, status, id, token)]);
      if (!results.at(-1).meta.changes) throw new AppError('The sync window ended. The previous report is still available.');
    },
    failure: (status, token) => db.prepare(`UPDATE ${table} SET status = ? WHERE id = ? AND lease = ?`).bind(status, id, token).run(),
  };
}

export async function ownedWorkspace(db, userId, id) {
  if (typeof id !== 'string' || !guestId.test(id)) throw new AppError('Choose an available account.');
  const stored = await db.prepare('SELECT id FROM account_workspaces WHERE user_id = ? AND id = ?').bind(userId, id).first();
  if (!stored) throw new AppError('Choose an available account.');
  return accountPrefix + stored.id;
}

function firstAccountName(registry, userId) {
  const saved = registry.find(item => item.id === mainWorkspaceId(userId));
  if (saved) return saved.name;
  const names = new Set(registry.map(item => item.name.toLowerCase()));
  let name = mainAccountName;
  for (let count = 2; names.has(name.toLowerCase()); count++) name = `${mainAccountName} (${count})`;
  return name;
}

export async function listWorkspaces(db, userId) {
  const {results} = await db.prepare('SELECT id, name FROM account_workspaces WHERE user_id = ? ORDER BY name')
    .bind(userId).all();
  const primaryId = mainWorkspaceId(userId);
  return [{id: '', name: firstAccountName(results, userId)}, ...results.filter(item => item.id !== primaryId)];
}

export async function otherWorkspaceAccounts(env, userId, accountId) {
  const primaryName = userId === 'owner' ? 'connection' : `guest:${userId}:connection`;
  const {results} = await env.DB.prepare(`
    SELECT name, payload FROM vault WHERE name = ?
      OR name IN (SELECT 'workspace:' || id || ':connection' FROM account_workspaces
        WHERE user_id = ? AND length(id) = 36 AND id <> ?)
  `).bind(accountId ? primaryName : '', userId, accountId).all();
  const connections = await Promise.all(results.map(async ({name, payload}) => {
    const scope = name === primaryName ? userId : name.slice(0, -':connection'.length);
    return unseal(await vaultKey(env, scope), `vault:${name}`, payload);
  }));
  return new Set(connections.flatMap(connection => [connection.account, ...(connection.hashes ?? [])]));
}

export async function assignmentWorkspaces(env, primary, userId) {
  const [registry, months, connection, {results}] = await Promise.all([
    primary.state(), primary.months(), primary.read('connection'),
    env.DB.prepare(`
      SELECT w.id, w.name, v.payload,
        w.last_sync IS NOT NULL OR EXISTS (SELECT 1 FROM months
          WHERE month BETWEEN 'workspace:' || w.id || ':0000-01' AND 'workspace:' || w.id || ':9999-12') AS history
      FROM account_workspaces w LEFT JOIN vault v ON v.name = 'workspace:' || w.id || ':connection'
      WHERE w.user_id = ? ORDER BY w.name
    `).bind(userId).all(),
  ]);
  const mainName = firstAccountName(results, userId);
  const additional = await Promise.all(results.filter(item => guestId.test(item.id)).map(async ({id, name, payload, history}) => {
    const scope = accountPrefix + id;
    return {id, name, history: Boolean(history), connection: payload ?
      await unseal(await vaultKey(env, scope), `vault:${scope}:connection`, payload) : null};
  }));
  return [{id: '', name: mainName, history: Boolean(registry?.last_sync || months.length), connection}, ...additional];
}

export const insertWorkspace = (db, userId, id, name) =>
  db.prepare('INSERT INTO account_workspaces (id, user_id, name) VALUES (?, ?, ?)').bind(id, userId, name);

function workspaceName(value, primary = false) {
  const name = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  if (!name || name.length > 48 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw new AppError('Choose an account name from 1 to 48 characters.');
  if (!primary && name.toLowerCase() === mainAccountName.toLowerCase())
    throw new AppError('Main account is reserved for your first account.');
  return name;
}

export async function createWorkspace(db, userId, value) {
  const name = workspaceName(value);
  await db.prepare('INSERT INTO account_workspaces (id, user_id, name) VALUES (?, ?, ?) ON CONFLICT(user_id, name) DO NOTHING')
    .bind(crypto.randomUUID(), userId, name).run();
  const account = await db.prepare('SELECT id, name FROM account_workspaces WHERE user_id = ? AND name = ?')
    .bind(userId, name).first();
  if (!account || !guestId.test(account.id)) throw new AppError('You already use that account name.');
  return account;
}

export async function renameWorkspace(db, userId, accountId, value) {
  const name = workspaceName(value, !accountId);
  const id = accountId || mainWorkspaceId(userId);
  const changed = accountId
    ? await db.prepare('UPDATE OR IGNORE account_workspaces SET name = ? WHERE user_id = ? AND id = ?')
      .bind(name, userId, id).run()
    : await db.prepare('INSERT OR IGNORE INTO account_workspaces (id, user_id, name) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name WHERE NOT EXISTS (SELECT 1 FROM account_workspaces WHERE user_id = ? AND name = ? AND id <> ?)')
      .bind(id, userId, name, userId, name, id).run();
  if (!changed.meta.changes) throw new AppError('You already use that account name.');
  return {id: accountId, name};
}
