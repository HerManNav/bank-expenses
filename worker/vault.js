const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class AppError extends Error {}

export async function vaultKey(env, userId = 'owner') {
  const raw = Uint8Array.fromBase64(env.DATA_KEY ?? '');
  if (raw.length !== 32) throw new AppError('Configure the Worker’s 32-byte data key.');
  if (userId !== 'owner') {
    const root = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('BankExpenses/workspace/v1'),
      info: encoder.encode(userId)}, root, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
  }
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(key, purpose, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = encoder.encode(JSON.stringify(value));
  if (body.length > 450_000) throw new AppError('This month exceeds the storage limit. The previous report is still available.');
  const sealed = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: encoder.encode(purpose)}, key, body));
  const result = new Uint8Array(iv.length + sealed.length);
  result.set(iv);
  result.set(sealed, iv.length);
  return result.buffer;
}

export async function unseal(key, purpose, payload) {
  const data = new Uint8Array(payload);
  const bytes = await crypto.subtle.decrypt({name: 'AES-GCM', iv: data.subarray(0, 12),
    additionalData: encoder.encode(purpose)}, key, data.subarray(12));
  return JSON.parse(decoder.decode(bytes));
}

export async function readVault(db, key, name, fallback = null) {
  const entry = await db.prepare('SELECT payload FROM vault WHERE name = ?').bind(name).first();
  return entry ? unseal(key, `vault:${name}`, entry.payload) : fallback;
}

export async function writeVault(db, key, name, value) {
  const payload = await seal(key, `vault:${name}`, value);
  await db.prepare('INSERT INTO vault VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET payload = excluded.payload').bind(name, payload).run();
}

export async function lease(db, action, workspaceId = 'owner') {
  const owner = workspaceId === 'owner';
  const table = owner ? 'sync_state' : 'guest_sync_state';
  const workspace = owner ? 1 : workspaceId;
  const id = crypto.randomUUID();
  const now = Date.now();
  const claimed = await db.prepare(`UPDATE ${table} SET lease = ?, lease_until = ? WHERE id = ? AND lease_until <= ?`)
    .bind(id, now + 600_000, workspace, now).run();
  if (!claimed.meta.changes) throw new AppError('Another banking operation is running. Try again shortly.');
  try { return await action(id); }
  finally {
    await db.prepare(`UPDATE ${table} SET lease = NULL, lease_until = 0 WHERE id = ? AND lease = ?`).bind(workspace, id).run();
  }
}
