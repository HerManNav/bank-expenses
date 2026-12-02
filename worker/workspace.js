import { AppError, lease, readVault, seal, unseal, writeVault } from './vault.js';

export const guestId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function workspace(db, key, userId = 'owner') {
  const owner = userId === 'owner';
  if (!owner && !guestId.test(userId)) throw new AppError('Invalid workspace.');
  const prefix = owner ? '' : `guest:${userId}:`;
  const table = owner ? 'sync_state' : 'guest_sync_state';
  const id = owner ? 1 : userId;
  const activeLease = `EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND lease = ?)`;
  const monthKey = month => `${prefix}${month}`;
  const vaultName = name => `${prefix}${name}`;

  return {
    owner,
    callbackPath: owner ? '/auth/callback' : `/auth/local/${userId}`,
    read: (name, fallback) => readVault(db, key, vaultName(name), fallback),
    write: (name, value) => writeVault(db, key, vaultName(name), value),
    clear: name => db.prepare('DELETE FROM vault WHERE name = ?').bind(vaultName(name)).run(),
    lease: action => lease(db, action, userId),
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
    async commit(months, token, lastSync, day, status, connection) {
      const writes = await Promise.all([...months].map(async ([month, entries]) => {
        const slot = monthKey(month);
        if (!entries.size) return db.prepare(`DELETE FROM months WHERE month = ? AND ${activeLease}`).bind(slot, id, token);
        const payload = await seal(key, `month:${slot}`, [...entries]);
        return db.prepare(`INSERT INTO months SELECT ?, ? WHERE ${activeLease}
          ON CONFLICT(month) DO UPDATE SET payload = excluded.payload`).bind(slot, payload, id, token);
      }));
      if (connection) {
        const name = vaultName('connection');
        const payload = await seal(key, `vault:${name}`, connection);
        writes.push(db.prepare(`INSERT INTO vault SELECT ?, ? WHERE ${activeLease}
          ON CONFLICT(name) DO UPDATE SET payload = excluded.payload`).bind(name, payload, id, token));
      }
      const results = await db.batch([...writes, db.prepare(
        `UPDATE ${table} SET last_sync = ?, last_day = ?, status = ? WHERE id = ? AND lease = ?`,
      ).bind(lastSync, day, status, id, token)]);
      if (!results.at(-1).meta.changes) throw new AppError('The sync window ended. The previous report is still available.');
    },
    failure: (status, token) => db.prepare(`UPDATE ${table} SET status = ? WHERE id = ? AND lease = ?`).bind(status, id, token).run(),
  };
}
