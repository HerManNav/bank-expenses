import { AppError, lease, readVault, seal, unseal, writeVault } from './vault.js';

export const guestId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const accountPrefix = 'workspace:';

export function workspace(db, key, scope = 'owner') {
  const owner = scope === 'owner';
  const additional = scope.startsWith(accountPrefix);
  const id = owner ? 1 : additional ? scope.slice(accountPrefix.length) : scope;
  if (!owner && !guestId.test(id)) throw new AppError('Invalid workspace.');
  const prefix = owner ? '' : additional ? `${scope}:` : `guest:${id}:`;
  const table = owner ? 'sync_state' : additional ? 'account_workspaces' : 'guest_sync_state';
  const activeLease = `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND lease = ?)`;
  const monthKey = month => `${prefix}${month}`;
  const vaultName = name => `${prefix}${name}`;

  return {
    owner,
    accountId: additional ? id : '',
    callbackPath: additional ? null : owner ? '/auth/callback' : `/auth/bank/${id}`,
    read: (name, fallback) => readVault(db, key, vaultName(name), fallback),
    write: (name, value) => writeVault(db, key, vaultName(name), value),
    clear: name => db.prepare('DELETE FROM vault WHERE name = ?').bind(vaultName(name)).run(),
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
    async replaceMonth(month, entries, token) {
      const slot = monthKey(month);
      const payload = await seal(key, `month:${slot}`, entries);
      const result = await db.prepare(`UPDATE months SET payload = ? WHERE month = ? AND ${activeLease}`)
        .bind(payload, slot, id, token).run();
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
  if (typeof id !== 'string' || !guestId.test(id)) throw new AppError('Choose an available workspace.');
  const stored = await db.prepare('SELECT id FROM account_workspaces WHERE user_id = ? AND id = ?').bind(userId, id).first();
  if (!stored) throw new AppError('Choose an available workspace.');
  return accountPrefix + stored.id;
}

export async function listWorkspaces(db, userId) {
  const {results} = await db.prepare('SELECT id, name FROM account_workspaces WHERE user_id = ? ORDER BY name')
    .bind(userId).all();
  return [{id: '', name: 'Main workspace'}, ...results];
}

export async function createWorkspace(db, userId, value) {
  const name = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  if (!name || name.length > 48 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name) || name.toLowerCase() === 'main workspace')
    throw new AppError('Choose a workspace name from 1 to 48 characters, different from Main workspace.');
  await db.prepare('INSERT INTO account_workspaces (id, user_id, name) VALUES (?, ?, ?) ON CONFLICT(user_id, name) DO NOTHING')
    .bind(crypto.randomUUID(), userId, name).run();
  return db.prepare('SELECT id, name FROM account_workspaces WHERE user_id = ? AND name = ?').bind(userId, name).first();
}
