import { summarize } from './spending.js';

const byId = id => document.getElementById(id);
const euros = new Intl.NumberFormat(undefined, {style: 'currency', currency: 'EUR'});
const monthFormat = new Intl.DateTimeFormat(undefined, {month: 'long', year: 'numeric', timeZone: 'UTC'});
const localDate = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeZone: 'Europe/Madrid'});
const localTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Madrid'});
let state;
let currentRecords = [];
let busy = false;

function show(message, error = false, target = 'status') {
  const element = byId(target);
  element.textContent = message ?? '';
  element.classList.toggle('error', error);
}

async function request(path, data) {
  const options = data === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(data)};
  const response = await fetch(path, {...options, cache: 'no-store', credentials: 'same-origin'});
  if (response.status === 403 || response.redirected) throw new Error('Your sign-in may have expired. Reload the page to sign in again.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'BankExpenses could not finish this action.');
  return result;
}

function updateButtons() {
  const approved = state?.expires && Date.parse(state.expires) > Date.now();
  byId('sync').disabled = busy || !approved;
  byId('download').disabled = busy || !state?.lastSync;
  byId('edit-rules').disabled = busy || !state;
  byId('schedule').disabled = busy || !(state?.nightly || approved && state?.lastSync);
  byId('schedule').textContent = state?.nightly ? 'Pause nightly updates' : 'Enable nightly updates';
  byId('authorize').disabled = busy || !state;
  byId('copy-callback').disabled = !state;
  byId('month').disabled = busy || !state?.months.length;
  byId('save-rules').disabled = busy;
}

async function load() {
  const selector = byId('month');
  const savedMonth = selector.value;
  state = await request('/api/status');
  byId('connection').textContent = state.expires ? Date.parse(state.expires) > Date.now()
    ? `Approved until ${localDate.format(new Date(state.expires))}` : 'Renew approval' : 'Ready to connect';
  byId('last-sync').textContent = state.lastSync ? localTime.format(new Date(state.lastSync)) : 'No sync yet';
  byId('nightly').textContent = state.nightly ? 'On at 01:00' : 'Paused';
  byId('callback').value = state.callback;
  selector.replaceChildren();
  if (!state.months.length) selector.add(new Option('No months available', ''));
  for (const month of state.months) selector.add(new Option(monthFormat.format(new Date(`${month}-01T00:00:00Z`)), month));
  if (state.months.includes(savedMonth)) selector.value = savedMonth;
  await loadMonth();
}

async function loadMonth() {
  const month = byId('month').value;
  currentRecords = month ? await request(`/api/month?month=${encodeURIComponent(month)}`) : [];
  render();
}

function render() {
  const {totals} = summarize(currentRecords, state.rules);
  byId('categories').replaceChildren();
  for (const [category, cents] of totals) {
    const row = byId('categories').insertRow();
    row.insertCell().textContent = category;
    row.insertCell().textContent = euros.format(cents / 100);
  }
  byId('table').hidden = byId('total-panel').hidden = !totals.length;
  byId('empty').hidden = Boolean(totals.length);
  byId('empty').textContent = state.lastSync ? 'No posted spending to summarize for this month.' : 'Connect ING and run your first sync to see your spending.';
  byId('total').textContent = euros.format(totals.reduce((sum, [, value]) => sum + value, 0) / 100);
}

async function work(loading, operation, target = 'status') {
  if (busy) return;
  busy = true;
  updateButtons();
  show(loading, false, target);
  try { await operation(); }
  catch (error) { show(error instanceof SyntaxError ? 'The server returned an unexpected response. Try again.' : error.message, true, target); }
  finally { busy = false; updateButtons(); }
}

function addRule(category = '', terms = []) {
  const container = byId('rules');
  const row = document.createElement('div');
  row.className = 'rule';
  for (const [name, value, limit] of [['Category', category, 100], ['Match terms (comma-separated)', terms.join(', '), 5400]]) {
    const label = document.createElement('label');
    label.textContent = name;
    const input = document.createElement('input');
    input.value = value;
    input.maxLength = limit;
    label.append(input);
    row.append(label);
  }
  const actions = document.createElement('div');
  actions.className = 'rule-actions';
  for (const [name, click] of [['Move up', () => row.previousElementSibling?.before(row)], ['Remove', () => row.remove()]]) {
    const button = document.createElement('button');
    button.textContent = name;
    button.addEventListener('click', click);
    actions.append(button);
  }
  row.append(actions);
  container.append(row);
}

for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => byId(button.dataset.close).close());
byId('open-connect').addEventListener('click', () => { show('', false, 'connect-status'); byId('connect-dialog').showModal(); });
byId('sign-out').addEventListener('click', () => work('Signing out…', async () => {
  const response = await fetch('/auth/passkey/logout', {method: 'POST'});
  if (!response.ok) throw new Error('BankExpenses could not finish signing out. Try again.');
  location.replace('/');
}));
byId('authorize').addEventListener('click', () => work('Opening ING approval…', async () => {
  const {url} = await request('/api/connect', {});
  window.location.assign(url);
}, 'connect-status'));
byId('copy-callback').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(byId('callback').value); show('Redirect URL copied.', false, 'connect-status'); }
  catch { byId('callback').select(); show('Copy the selected redirect URL.', false, 'connect-status'); }
});
byId('month').addEventListener('change', () => work('Loading spending…', async () => { await loadMonth(); show(state.status); }));
byId('sync').addEventListener('click', () => work('Syncing booked transactions…', async () => {
  const result = await request('/api/sync', {});
  await load();
  show(result.message);
}));
byId('schedule').addEventListener('click', () => work('Updating the schedule…', async () => {
  const result = await request('/api/nightly', {enabled: !state.nightly});
  await load();
  show(result.message);
}));
byId('edit-rules').addEventListener('click', () => {
  byId('rules').replaceChildren();
  for (const rule of state.rules) addRule(rule.category, rule.contains);
  show('', false, 'rules-status');
  byId('rules-dialog').showModal();
});
byId('add-rule').addEventListener('click', () => addRule());
byId('save-rules').addEventListener('click', () => work('Saving rules…', async () => {
  const rules = [...byId('rules').children].map(row => {
    const [category, terms] = row.querySelectorAll('input');
    return {category: category.value.trim(), contains: terms.value.split(',').map(term => term.trim()).filter(Boolean)};
  });
  const {message} = await request('/api/rules', rules);
  byId('rules-dialog').close();
  state.rules = rules;
  render();
  show(message);
}, 'rules-status'));
byId('download').addEventListener('click', () => work('Preparing your Excel workbook…', async () => {
  const {workbook} = await import('./excel.js');
  const months = [];
  for (let index = 0; index < state.months.length; index += 4) {
    months.push(...await Promise.all(state.months.slice(index, index + 4).map(async month =>
      [month, await request(`/api/month?${new URLSearchParams({month, revision: state.lastSync})}`)])));
  }
  const blob = new Blob(workbook(months, state.rules, state.lastSync), {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'Spending Summary.xlsx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  show('Excel download prepared.');
}));

work('Loading your spending summary…', async () => {
  await load();
  const approval = new URLSearchParams(location.search).get('approval');
  if (approval) history.replaceState(null, '', '/');
  if (approval === 'connected') show('ING approved. Select Sync now to fetch transactions.');
  else if (approval === 'retry') show('Approval could not be completed. Open Connect ING to try again.', true);
  else show(state.status ?? '');
});
