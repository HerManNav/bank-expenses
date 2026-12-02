import { ruleGroup, spendingGroups, summarize } from './spending.js';
import { chartColor, drawDonut, groupColor } from './chart.js';
import { lastTwelveMonths, renderTrend, summarizeTrend } from './trend.js';

const byId = id => document.getElementById(id);
const euros = new Intl.NumberFormat(undefined, {style: 'currency', currency: 'EUR'});
const monthFormat = new Intl.DateTimeFormat(undefined, {month: 'long', year: 'numeric', timeZone: 'UTC'});
const localDate = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeZone: 'Europe/Madrid'});
const localTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Madrid'});
const percent = new Intl.NumberFormat(undefined, {style: 'percent', maximumFractionDigits: 1});
const amount = cents => euros.format(cents / 100);
const pageSize = 25;
const monthRequests = new Map();
let state;
let currentRecords = [];
let report;
let busy = false;
let chartGroup;
let chartCategory;
let categoryLimit = pageSize;
let reviewLimit = pageSize;
let trendVisible = false;
let trendGeneration = 0;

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
  byId('edit-accounts').disabled = busy || !state;
  byId('open-review').disabled = busy || !currentRecords.length;
  byId('refresh-history').disabled = busy || !approved;
  byId('save-account').disabled = busy;
  byId('schedule').disabled = busy || !(state?.nightly || approved && state?.lastSync);
  byId('schedule').textContent = state?.nightly ? 'Pause nightly updates' : 'Enable nightly updates';
  byId('authorize').disabled = busy || !state;
  byId('copy-callback').disabled = !state;
  byId('month').disabled = busy || !state?.months.length;
  byId('save-rules').disabled = busy;
}

async function load() {
  invalidateReports();
  const selector = byId('month');
  const savedMonth = selector.value;
  state = await request('/api/status?rules=custom');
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
  updateTrend();
}

function invalidateReports(month) {
  if (month) monthRequests.delete(month);
  else monthRequests.clear();
  trendGeneration += 1;
}

function monthRecords(month, revision = state.lastSync) {
  const cached = monthRequests.get(month);
  if (cached && cached.revision === revision) return cached.promise;
  const entry = {revision, promise: request(`/api/month?${new URLSearchParams({month, revision})}`)};
  monthRequests.set(month, entry);
  entry.promise.catch(() => { if (monthRequests.get(month) === entry) monthRequests.delete(month); });
  return entry.promise;
}

async function loadMonth() {
  const month = byId('month').value;
  currentRecords = month ? await monthRecords(month) : [];
  render();
}

async function chooseMonth(month, focus = false) {
  if (busy) return;
  byId('month').value = month;
  await work('Loading spending…', async () => {
    chartGroup = chartCategory = undefined;
    byId('tag-filter').value = '';
    await loadMonth();
    show(state.status);
  });
  if (focus) byId('month').focus();
}

async function updateTrend() {
  if (!trendVisible || !state) return;
  const generation = ++trendGeneration;
  const {months: saved, lastSync, rules} = state;
  const months = lastTwelveMonths();
  const available = months.filter(month => saved.includes(month));
  const reports = new Map();
  byId('trend-status').textContent = 'Loading spending history…';
  try {
    for (let index = 0; index < available.length; index += 4) {
      if (generation !== trendGeneration) return;
      const batch = await Promise.all(available.slice(index, index + 4).map(async month =>
        [month, summarize(await monthRecords(month, lastSync), rules)]));
      for (const [month, monthly] of batch) reports.set(month, monthly);
    }
    if (generation !== trendGeneration) return;
    byId('trend-chart').hidden = false;
    renderTrend({period: byId('trend-period'), details: byId('trend-details'), columns: byId('trend-columns'),
      scale: byId('trend-scale'), scroller: byId('trend-scroll'), legendNode: byId('trend-legend')},
    summarizeTrend(months, reports), month => chooseMonth(month, true));
    byId('trend-status').textContent = '';
  } catch (error) {
    if (generation === trendGeneration) byId('trend-status').textContent = error.message || 'Could not load spending history.';
  }
}

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function renderChart() {
  const tag = byId('tag-filter').value;
  const groups = tag ? spendingGroups(report.transactions, tag) : report.groups;
  const group = groups.find(item => item.name === chartGroup);
  const category = group?.categories.find(item => item.name === chartCategory);
  const segments = group?.categories ?? groups.map(item => ({...item, color: groupColor(item.name)}));
  const chartTotal = group?.cents ?? segments.reduce((sum, item) => sum + item.cents, 0);
  byId('all-groups').hidden = !group;
  byId('spending-title').textContent = group?.name ?? 'Spending by category';
  byId('spending-chart').hidden = segments.length === 0;
  byId('chart-caption').textContent = category?.name ?? (group ? group.name : tag || 'Monthly spending');
  byId('chart-amount').textContent = amount(category?.cents ?? chartTotal);
  drawDonut(byId('donut'), segments, category?.name);
  const legend = byId('chart-legend');
  legend.replaceChildren();
  for (const [index, segment] of segments.entries()) {
    const item = element('li');
    const button = element('button', undefined, 'chart-key');
    const swatch = element('span', undefined, 'chart-swatch');
    swatch.style.backgroundColor = segment.color ?? chartColor(index);
    const name = element('span', segment.name, 'chart-name');
    const value = element('strong', amount(segment.cents), 'chart-value');
    const portion = element('span', percent.format(segment.cents / chartTotal), 'chart-share');
    button.append(swatch, name, value, portion);
    button.setAttribute('aria-pressed', String(category?.name === segment.name));
    button.addEventListener('click', () => {
      if (group) chartCategory = chartCategory === segment.name ? undefined : segment.name;
      else { chartGroup = segment.name; chartCategory = undefined; }
      categoryLimit = pageSize;
      renderChart();
      if (group) byId('chart-legend').querySelectorAll('button')[index]?.focus();
      else byId('all-groups').focus();
    });
    item.append(button);
    legend.append(item);
  }
  const categoryRows = category ? report.transactions.filter(item =>
    item.kind === 'spending' && item.group === group.name && item.category === category.name &&
    (!tag || item.tags.includes(tag))).sort(byDate) : [];
  byId('category-details').hidden = !category;
  byId('category-title').textContent = category?.name ?? '';
  byId('category-transactions').replaceChildren(...categoryRows.slice(0, categoryLimit).map(transactionRow));
  byId('show-category-rows').hidden = categoryRows.length <= categoryLimit;
}

function byDate(a, b) { return b.date.localeCompare(a.date); }

function transactionRow(item) {
  const row = element('li', undefined, 'transaction-row');
  const description = element('div', undefined, 'transaction-description');
  description.append(element('strong', item.party || item.description || 'Bank transaction'));
  if (item.party && item.description && item.description !== item.party) description.append(element('p', item.description));
  const secondary = element('div', undefined, 'transaction-meta');
  secondary.append(element('span', monthDay(item.date)));
  for (const tag of item.tags) secondary.append(element('span', tag, 'tag'));
  description.append(secondary);
  row.append(description, element('strong', amount(Math.abs(item.cents)), 'transaction-amount'));
  return row;
}

function monthDay(date) {
  return localDate.format(new Date(`${date}T12:00:00Z`));
}

function renderReview() {
  const selected = byId('review-filter').value;
  const rows = report.transactions.filter(item => item.cents < 0 && (
    selected === 'all' || (selected === 'internal' ? item.kind === 'internal' : item.possible)
  )).sort((a, b) => a.cents - b.cents || byDate(a, b));
  const list = byId('review-rows');
  list.replaceChildren();
  for (const item of rows.slice(0, reviewLimit)) {
    const row = transactionRow(item);
    const controls = element('div', undefined, 'transaction-actions');
    const internal = item.kind === 'internal';
    const status = internal ? (item.decision === true ? 'Marked internal' : 'Detected internal')
      : item.decision === false ? 'Confirmed as spending' : item.possible ? 'Possible transfer' : item.category;
    controls.append(element('span', status, 'review-badge'));
    const toggle = element('button', internal ? 'Count as spending' : 'Mark as internal');
    toggle.addEventListener('click', () => saveReview(item.index, !internal));
    controls.append(toggle);
    if (item.decision !== undefined) {
      const reset = element('button', 'Use automatic', 'subtle');
      reset.addEventListener('click', () => saveReview(item.index, null));
      controls.append(reset);
    }
    row.append(controls);
    list.append(row);
  }
  byId('review-empty').hidden = rows.length > 0;
  byId('review-empty').textContent = selected === 'possible' ? 'No possible transfers in this month. Switch to All debits to review another entry.'
    : 'No transactions match this view.';
  byId('show-review-rows').hidden = rows.length <= reviewLimit;
}

function render() {
  report = summarize(currentRecords, state.rules);
  const select = byId('tag-filter');
  const previous = select.value;
  const tags = [...new Set(report.transactions.flatMap(item => item.tags))].sort((a, b) => a.localeCompare(b));
  select.replaceChildren(new Option('All tags', ''), ...tags.map(tag => new Option(tag, tag)));
  if (tags.includes(previous)) select.value = previous;
  select.disabled = tags.length === 0;
  renderChart();
  byId('empty').hidden = report.total > 0;
  byId('empty').textContent = state.lastSync ? 'No spending to show for this month.' : 'Connect ING and run your first sync to see your spending.';
  byId('transfer-summary').hidden = !currentRecords.length;
  byId('transferred').textContent = `${amount(report.internalTotal)} in internal transfers excluded`;
  byId('pending-transfers').textContent = report.possibleTotal
    ? `${amount(report.possibleTotal)} in possible transfers still included.` : '';
  if (byId('review-dialog').open) renderReview();
}

function saveReview(index, decision) {
  const month = byId('month').value;
  return work('Saving transfer review…', async () => {
    const result = await request('/api/transfer-review', {month, revision: state.lastSync, index, decision});
    invalidateReports(month);
    await loadMonth();
    updateTrend();
    show(result.message, false, 'review-status');
  }, 'review-status');
}

function renderAccounts() {
  const list = byId('account-list');
  list.replaceChildren();
  state.accounts.forEach((label, index) => {
    const remove = element('button', 'Remove', 'subtle');
    remove.setAttribute('aria-label', `Remove account ${label}`);
    remove.addEventListener('click', () => changeAccount({index, label}, 'Account removed.'));
    const row = element('li');
    row.append(element('span', label), remove);
    list.append(row);
  });
}

function changeAccount(data, message) {
  return work('Saving account list…', async () => {
    const {accounts} = await request('/api/own-accounts', data);
    state.accounts = accounts;
    byId('own-iban').value = '';
    renderAccounts();
    invalidateReports();
    await loadMonth();
    updateTrend();
    show(message, false, 'account-status');
  }, 'account-status');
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

function addRule(rule = {category: '', contains: []}) {
  const container = byId('rules');
  const row = document.createElement('div');
  row.className = 'rule';
  for (const [name, value, limit] of [
    ['Group', ruleGroup(rule), 100], ['Category', rule.category, 100],
    ['Tags (comma-separated)', (rule.tags ?? []).join(', '), 336],
    ['Match terms (comma-separated)', rule.contains.join(', '), 5400],
  ]) {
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
byId('month').addEventListener('change', event => chooseMonth(event.currentTarget.value));
byId('tag-filter').addEventListener('change', () => {
  chartGroup = chartCategory = undefined;
  renderChart();
});
byId('all-groups').addEventListener('click', () => {
  chartGroup = chartCategory = undefined;
  renderChart();
  byId('chart-legend').querySelector('button')?.focus();
});
byId('show-category-rows').addEventListener('click', () => { categoryLimit += pageSize; renderChart(); });
byId('open-review').addEventListener('click', () => {
  reviewLimit = pageSize;
  byId('review-filter').value = 'possible';
  show('', false, 'review-status');
  renderReview();
  byId('review-dialog').showModal();
});
byId('review-filter').addEventListener('change', () => { reviewLimit = pageSize; renderReview(); });
byId('show-review-rows').addEventListener('click', () => { reviewLimit += pageSize; renderReview(); });
byId('refresh-history').addEventListener('click', () => work('Refreshing recent history from ING…', async () => {
  const result = await request('/api/sync', {refreshHistory: true});
  await load();
  show(result.message, false, 'review-status');
}, 'review-status'));
byId('edit-accounts').addEventListener('click', () => {
  renderAccounts();
  show('', false, 'account-status');
  byId('accounts-dialog').showModal();
});
byId('account-form').addEventListener('submit', event => {
  event.preventDefault();
  changeAccount({iban: byId('own-iban').value}, 'Account added.');
});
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
  for (const rule of state.rules) addRule(rule);
  show('', false, 'rules-status');
  byId('rules-dialog').showModal();
});
byId('add-rule').addEventListener('click', () => addRule());
byId('save-rules').addEventListener('click', () => work('Saving rules…', async () => {
  const rules = [...byId('rules').children].map(row => {
    const [group, category, tags, terms] = row.querySelectorAll('input');
    const split = input => input.value.split(',').map(term => term.trim()).filter(Boolean);
    return {group: group.value.trim(), category: category.value.trim(), tags: split(tags), contains: split(terms)};
  });
  const {message} = await request('/api/rules?rules=custom', rules);
  byId('rules-dialog').close();
  state.rules = rules;
  render();
  updateTrend();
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

const trendObserver = new IntersectionObserver(entries => {
  if (!entries.some(entry => entry.isIntersecting)) return;
  trendVisible = true;
  trendObserver.disconnect();
  updateTrend();
}, {rootMargin: '160px'});
trendObserver.observe(byId('trend-panel'));

work('Loading your spending summary…', async () => {
  await load();
  const approval = new URLSearchParams(location.search).get('approval');
  if (approval) history.replaceState(null, '', '/');
  if (approval === 'connected') show('ING approved. Select Sync now to fetch transactions.');
  else if (approval === 'retry') show('Approval could not be completed. Open Connect ING to try again.', true);
  else show(state.status ?? '');
});
