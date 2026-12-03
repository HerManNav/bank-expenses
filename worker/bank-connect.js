import { BankApprovalError, sameBank } from './banking.js';
import { bankClient } from './bank-profile.js';
import { AppError, vaultKey } from './vault.js';
import { assignmentWorkspaces, insertWorkspace, workspace } from './workspace.js';

const pendingKey = 'pending-bank';
const selectionKey = 'bank-assignment';
const approvalLifetime = 15 * 60_000;
const fresh = value => Boolean(value && Date.now() - value.created <= approvalLifetime);
const identities = connection => [connection.account, ...(connection.hashes ?? [])];
const available = slot => !slot.connection && !slot.history;

export function startBankApproval(env, primary, bank, returnId) {
  return primary.lease(async () => {
    const client = await bankClient(env, primary);
    await client.check();
    const state = `bank.${crypto.randomUUID()}`;
    const approval = await client.start(state, true, bank);
    await env.DB.batch([
      await primary.put(pendingKey, {state, bank: approval.bank, returnId, created: Date.now()}),
      primary.remove(selectionKey),
    ]);
    return {url: approval.url};
  });
}

export function finishBankApproval(env, primary, url) {
  return primary.lease(async () => {
    const pending = await primary.read(pendingKey);
    const codes = url.searchParams.getAll('code');
    const states = url.searchParams.getAll('state');
    const returnId = pending?.returnId ?? '';
    if (!fresh(pending) || states.length !== 1 || states[0] !== pending.state ||
        codes.length !== 1 || !codes[0] || codes[0].length > 4096 || url.searchParams.has('error'))
      return {outcome: 'retry', returnId};
    await primary.clear(pendingKey);
    try {
      const client = await bankClient(env, primary);
      await client.check();
      const accounts = await client.finish(codes[0], pending.bank);
      const seen = new Set();
      const distinct = accounts.filter(({connection}) => {
        const keys = [connection.uid, ...identities(connection)];
        const duplicate = keys.some(key => seen.has(key));
        keys.forEach(key => seen.add(key));
        return !duplicate;
      });
      await primary.write(selectionKey, {bank: pending.bank, accounts: distinct, nonce: crypto.randomUUID(), created: Date.now()});
      return {outcome: 'assign-bank', returnId};
    } catch (error) {
      return {outcome: error instanceof BankApprovalError ? error.outcome : 'retry', returnId};
    }
  });
}

async function bankAssignment(env, primary, userId) {
  const saved = await primary.read(selectionKey);
  if (!fresh(saved) || Date.parse(saved.accounts[0].connection.expires) <= Date.now()) return null;
  const workspaces = await assignmentWorkspaces(env, primary, userId);
  const accounts = saved.accounts.map(({connection, label}, index) => {
    const hashes = new Set(identities(connection));
    const occupied = workspaces.filter(slot => slot.connection && identities(slot.connection).some(hash => hashes.has(hash)));
    // Alternate hashes can be shared by different accounts. Prefer a stable primary hash when present.
    const primaryMatches = occupied.filter(({connection: linked}) =>
      connection.account === linked.account || connection.account === linked.hashes?.[0]);
    const candidates = primaryMatches.length ? primaryMatches : occupied;
    const existing = candidates.length === 1 && sameBank(connection.bank, candidates[0].connection.bank ?? 'ING') ? candidates[0] : null;
    return {label, index, connection, existing, blocked: !existing && occupied.length > 0};
  });
  return {bank: saved.bank, nonce: saved.nonce, accounts, workspaces};
}

export async function bankAssignments(env, primary, userId) {
  const assignment = await bankAssignment(env, primary, userId);
  if (!assignment) return {assignment: null};
  const {bank, nonce, accounts, workspaces} = assignment;
  return {assignment: {bank, nonce, workspaces: workspaces.filter(available).map(({id, name}) => ({id, name})),
    accounts: accounts.map(({label, index, existing, blocked}) =>
      ({label, index, existing: existing ? {id: existing.id, name: existing.name} : null, blocked}))}};
}

function unusedName(names, bank, label) {
  const base = `${bank.slice(0, 27)} · ${/\d{4}$/.exec(label)?.[0] ?? label}`;
  let name = base;
  for (let count = 2; names.has(name.toLowerCase()); count++) name = `${base} (${count})`;
  names.add(name.toLowerCase());
  return name;
}

export function assignBankAccounts(env, primary, userId, input) {
  return primary.lease(async () => {
    const selection = await bankAssignment(env, primary, userId);
    if (!selection || input?.nonce !== selection.nonce)
      throw new AppError('This approval expired. Open Connect your bank to approve again.');
    const {accounts, workspaces, bank} = selection;
    if (!Array.isArray(input.assignments) || !input.assignments.length || input.assignments.length > accounts.length)
      throw new AppError('Choose where to import at least one bank account.');
    const usedAccounts = new Set();
    const usedWorkspaces = new Set();
    const names = new Set(workspaces.map(slot => slot.name.toLowerCase()));
    const statements = [];
    const assigned = [];
    for (const entry of input.assignments) {
      const {index, destination} = entry ?? {};
      const account = Number.isSafeInteger(index) ? accounts[index] : null;
      if (!account || account.blocked || usedAccounts.has(index) || typeof destination !== 'string')
        throw new AppError('Choose a different destination for each approved account.');
      const creating = destination === 'new';
      const slot = creating ? {id: crypto.randomUUID(), name: unusedName(names, bank, account.label)} :
        workspaces.find(item => item.id === destination);
      if (!slot || usedWorkspaces.has(slot.id) || (account.existing ? account.existing.id !== slot.id : !available(slot)))
        throw new AppError('Choose an empty account for each new connection and use the current account to renew a connection.');
      usedAccounts.add(index);
      usedWorkspaces.add(slot.id);
      const scope = slot.id && `workspace:${slot.id}`;
      const store = scope ? workspace(env.DB, await vaultKey(env, scope), scope) : primary;
      if (creating) statements.push(insertWorkspace(env.DB, userId, slot.id, slot.name));
      statements.push(await store.put('connection', {...account.connection,
        account: slot.connection?.account ?? account.connection.account, extendedHistory: true}));
      assigned.push({id: slot.id, name: slot.name, extendedHistory: !slot.history});
    }
    // Saving every destination and consuming the approval in one commit prevents partial assignments.
    await env.DB.batch([...statements, primary.remove(selectionKey)]);
    return {assigned};
  });
}
