import { createHash, createPrivateKey } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { banking, limitedJson } from '../worker/banking.js';
import { importWindow } from '../worker/sync.js';
import { AppError, seal, unseal } from '../worker/vault.js';

const origin = '__BANK_EXPENSES_ORIGIN__';
const sizeLimit = 1_500_000;
const prompt = createInterface({input: stdin, output: stdout});

async function exchange(path, code, body) {
  const response = await fetch(`${origin}${path}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45_000),
    headers: {authorization: `Bearer ${code}`, 'content-type': 'application/json'},
    body: JSON.stringify(body ?? {}),
  });
  const result = await limitedJson(response, 4096);
  if (!response.ok) throw new AppError(result.error || 'BankExpenses could not finish this action.');
  return result;
}

function limited(value, length) {
  return typeof value === 'string' ? value.slice(0, length) : undefined;
}

function transaction(row) {
  const bankCode = row.bank_transaction_code;
  return {
    status: row.status, booking_date: row.booking_date, value_date: row.value_date, transaction_date: row.transaction_date,
    credit_debit_indicator: row.credit_debit_indicator,
    transaction_amount: {currency: row.transaction_amount?.currency, amount: row.transaction_amount?.amount},
    creditor: {name: limited(row.creditor?.name, 512)}, debtor: {name: limited(row.debtor?.name, 512)},
    remittance_information: [limited(row.remittance_information?.join(' | ') || row.note, 1024) ?? ''],
    entry_reference: limited(row.entry_reference, 1024), reference_number: limited(row.reference_number, 1024),
    bank_transaction_code: {code: limited(bankCode?.code, 32), sub_code: limited(bankCode?.sub_code, 32),
      description: limited(bankCode?.description, 256)},
  };
}

async function loadProfile(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new AppError('The local connector profile could not be opened. Run the connector again with --setup.');
  }
}

async function saveProfile(path, profile) {
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(profile), {mode: 0o600, flag: 'wx'});
  await rename(temporary, path);
}

async function run() {
  if (!origin.startsWith('https://')) throw new AppError('Download the connector from your signed-in BankExpenses dashboard.');
  const code = (await prompt.question('Paste your BankExpenses sync code\n> ')).trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw new AppError('Copy a fresh sync code from your BankExpenses dashboard.');
  const {callback, lastSync} = await exchange('/connector/status', code);
  const callbackUrl = new URL(callback);
  if (callbackUrl.origin !== origin || !/^\/auth\/local\/[a-f0-9-]{36}$/.test(callbackUrl.pathname) ||
      callbackUrl.search || callbackUrl.hash || callbackUrl.username || callbackUrl.password)
    throw new AppError('BankExpenses returned an unexpected approval address.');

  const directory = join(homedir(), '.bankexpenses');
  const profileName = createHash('sha256').update(callback).digest('hex');
  const profileFile = join(directory, `${profileName}.json`);
  const profile = process.argv.includes('--setup') ? {} : await loadProfile(profileFile);
  let {applicationId, privateKeyPath} = profile;
  applicationId ??= (await prompt.question('Enter your Enable Banking application ID\n> ')).trim().toLowerCase();
  privateKeyPath ??= (await prompt.question('Enter the local path of the Enable Banking private key file\n> ')).trim().replace(/^"(.*)"$/, '$1');
  if (!privateKeyPath) throw new AppError('Choose the Enable Banking private key file saved on your computer.');
  privateKeyPath = resolve(privateKeyPath);
  let privateKey;
  try {
    privateKey = createPrivateKey(await readFile(privateKeyPath)).export({type: 'pkcs8', format: 'pem'});
  } catch {
    throw new AppError('The local private key file could not be read. Run the connector with --setup to choose it again.');
  }
  const localKey = await crypto.subtle.importKey('raw', createHash('sha256').update(privateKey).digest(), 'AES-GCM', false,
    ['encrypt', 'decrypt']);
  const client = await banking({APP_ORIGIN: origin, ENABLE_BANKING_APP_ID: applicationId, ENABLE_BANKING_PRIVATE_KEY: privateKey}, callback);
  await client.check();
  let connection = profile.connection ? await unseal(localKey, callback, Buffer.from(profile.connection, 'base64')) : null;
  const renewed = !connection || Date.parse(connection.expires) <= Date.now() || process.argv.includes('--renew');
  if (renewed) {
    const state = crypto.randomUUID();
    const {url, bank} = await client.start(state);
    stdout.write(`Open this approval link in the browser signed in to your BankExpenses workspace.\n${url}\n`);
    const approved = new URL((await prompt.question('After approval, copy the approval address from your dashboard and paste it here\n> ')).trim());
    const codes = approved.searchParams.getAll('code');
    const states = approved.searchParams.getAll('state');
    if (approved.origin !== origin || approved.pathname !== callbackUrl.pathname || approved.username || approved.password ||
        approved.searchParams.has('error') || states.length !== 1 || states[0] !== state ||
        codes.length !== 1 || !codes[0] || codes[0].length > 4096)
      throw new AppError('The approval address did not match this session. Start a new sync to try again.');
    connection = await client.finish(codes[0], bank, connection);
  }

  const extendedHistory = renewed || !lastSync || profile.historyPending === true;
  const sealed = Buffer.from(await seal(localKey, callback, connection)).toString('base64');
  const savedProfile = {applicationId, privateKeyPath, connection: sealed, historyPending: extendedHistory};
  await mkdir(directory, {recursive: true, mode: 0o700});
  await saveProfile(profileFile, savedProfile);

  const {from, until} = importWindow(lastSync, {extendedHistory});
  const rows = [];
  for await (const page of client.pages(connection.uid, from, until)) {
    for (const row of page) if (row?.status === 'BOOK') rows.push(transaction(row));
    if (rows.length > 7500) throw new AppError('This download exceeds the transaction limit.');
  }
  const upload = {revision: lastSync, account: connection.account, applicationId, expires: connection.expires, rows, extendedHistory};
  if (Buffer.byteLength(JSON.stringify(upload)) > sizeLimit) throw new AppError('This download exceeds the upload limit.');
  const result = await exchange('/connector/import', code, upload);
  await saveProfile(profileFile, {...savedProfile, historyPending: false});
  stdout.write(`${result.message}\nReturn to BankExpenses to view your expenses.\n`);
}

try { await run(); }
catch (error) {
  stdout.write(`${error instanceof AppError ? error.message : 'The connector stopped. Check your connection and start again with a fresh sync code.'}\n`);
  process.exitCode = 1;
} finally { prompt.close(); }
