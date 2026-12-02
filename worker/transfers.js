import { AppError, lease, readVault, unseal, writeVault } from './vault.js';
import { transferCandidate, transferLabel } from '../public/spending.js';

export function normalizeIban(value) {
  if (typeof value !== 'string' || value.length > 64) return null;
  const iban = value.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z\d]{11,30}$/.test(iban) || (iban.startsWith('ES') && !/^ES\d{22}$/.test(iban))) return null;
  let remainder = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    const digit = char.charCodeAt(0) - 48;
    remainder = digit < 10 ? (remainder * 10 + digit) % 97 : (remainder * 100 + digit - 7) % 97;
  }
  return remainder === 1 ? iban : null;
}

export function transferEvidence(row, debit) {
  const iban = normalizeIban((debit ? row.creditor_account : row.debtor_account)?.iban);
  const {code, sub_code: subCode, description} = row.bank_transaction_code ?? {};
  const internal = typeof description === 'string' && transferLabel('', description);
  const transfer = [code, subCode, description].some(value =>
    typeof value === 'string' && (/\b(?:ICDT|RCDT)\b/i.test(value) || transferCandidate(value)));
  return iban || internal || transfer ? {iban, internal, transfer} : undefined;
}

const accountsKey = 'own-accounts';
const reviewKey = month => `transfer-review:${month}`;
const mask = iban => `${iban.slice(0, 2)} •••• ${iban.slice(-4)}`;

export async function ownedAccounts(db, key) {
  return (await readVault(db, key, accountsKey, [])).map(mask);
}

export async function saveAccount(db, key, input) {
  return lease(db, async () => {
    const current = await readVault(db, key, accountsKey, []);
    if (input?.iban !== undefined) {
      const iban = normalizeIban(input.iban);
      if (!iban) throw new AppError('Enter a valid IBAN for an account you own.');
      if (!current.includes(iban)) {
        if (current.length === 30) throw new AppError('You can save up to 30 accounts.');
        current.push(iban);
      }
    } else {
      const {index, label} = input ?? {};
      if (!Number.isSafeInteger(index) || !current[index] || mask(current[index]) !== label)
        throw new AppError('Your accounts changed. Reload the dashboard and try again.');
      current.splice(index, 1);
    }
    await writeVault(db, key, accountsKey, current);
    return current.map(mask);
  });
}

export async function reportRows(db, key, month, payload) {
  const [entries, savedAccounts, decisions] = await Promise.all([
    unseal(key, `month:${month}`, payload),
    readVault(db, key, accountsKey, []),
    readVault(db, key, reviewKey(month), {}),
  ]);
  const accounts = new Set(savedAccounts);
  return entries.map(([id, record]) => {
    const origin = record[4];
    const ownAccount = accounts.has(origin?.iban);
    const decision = decisions[id];
    const flags = {ownAccount, internal: Boolean(origin?.internal), transfer: Boolean(origin?.transfer), decision};
    const row = record.slice(0, 4);
    return ownAccount || flags.internal || flags.transfer || decision !== undefined ? [...row, flags] : row;
  });
}

export async function reviewTransfer(db, key, {month, revision, index, decision}) {
  return lease(db, async () => {
    const current = await db.prepare('SELECT s.last_sync, m.payload FROM sync_state s LEFT JOIN months m ON m.month = ? WHERE s.id = 1')
      .bind(month).first();
    if (current.last_sync !== revision || !current.payload) throw new AppError('The month changed. Reload it before reviewing transfers.');
    const entries = await unseal(key, `month:${month}`, current.payload);
    const entry = entries[index];
    if (!entry || entry[1][1] >= 0) throw new AppError('Choose a debit in this month.');
    const decisions = await readVault(db, key, reviewKey(month), {});
    if (decision === null) delete decisions[entry[0]];
    else decisions[entry[0]] = decision;
    await writeVault(db, key, reviewKey(month), decisions);
    return {message: 'Transfer review saved.'};
  });
}
