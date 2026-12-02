import { DEFAULT_RULES, reviewCategory, spendingGroups, summarize } from './spending.js';
import { chartColor, drawDonut, groupColor } from './chart.js';
import { lastTwelveMonths, highlightTrendMonth, renderTrend, summarizeTrend } from './trend.js';

const byId = id => document.getElementById(id);
const euros = new Intl.NumberFormat(undefined, {style: 'currency', currency: 'EUR'});
const monthFormat = new Intl.DateTimeFormat(undefined, {month: 'long', year: 'numeric', timeZone: 'UTC'});
const localDate = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeZone: 'Europe/Madrid'});
const localTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Madrid'});
const percent = new Intl.NumberFormat(undefined, {style: 'percent', maximumFractionDigits: 1});
const amount = cents => euros.format(cents / 100);
const pageSize = 25;
const categoryOptions = Map.groupBy([...DEFAULT_RULES].sort((a, b) =>
  a.group.localeCompare(b.group) || a.category.localeCompare(b.category)), rule => rule.group);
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
  byId('open-connect').disabled = busy || !state;
  byId('open-review').disabled = busy || !currentRecords.length;
  byId('download').disabled = busy || !state?.lastSync;
  byId('refresh-history').disabled = busy || !approved;
  for (const id of ['generate-invite', 'prepare-certificate', 'save-application']) byId(id).disabled = busy;
  byId('review-filter').disabled = busy || !currentRecords.length;
  byId('authorize').disabled = busy || !state?.bankReady || !byId('bank-name').value;
  byId('confirm-bank-account').disabled = busy || !state?.selection || !byId('bank-account').value;
  byId('copy-callback').disabled = !state;
  byId('month').disabled = busy || !state?.months.length;
  for (const control of byId('review-rows').querySelectorAll('button, select')) control.disabled = busy;
}

async function load() {
  invalidateReports();
  const selector = byId('month');
  const savedMonth = selector.value;
  state = await request('/api/status');
  byId('connection').textContent = state.expires ? Date.parse(state.expires) > Date.now()
    ? `${state.bank} approved until ${localDate.format(new Date(state.expires))}` : 'Renew approval' : 'Ready to connect';
  byId('last-sync').textContent = state.lastSync ? localTime.format(new Date(state.lastSync)) : 'No sync yet';
  byId('open-invite').hidden = !state.owner;
  byId('callback').value = state.callback;
  byId('privacy-url').value = `${location.origin}/privacy.html`;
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
  highlightTrendMonth(byId('trend-columns'), month);
}

async function chooseMonth(month, focus = false) {
  if (busy) return;
  byId('month').value = month;
  await work('Loading spending…', async () => {
    chartGroup = chartCategory = undefined;
    reviewLimit = pageSize;
    byId('review-filter').value = 'all';
    show('', false, 'review-status');
    byId('tag-filter').value = '';
    await loadMonth();
    show('');
  });
  if (focus) byId('month').focus();
}

async function updateTrend() {
  if (!trendVisible || !state) return;
  const generation = ++trendGeneration;
  const {months: saved, lastSync} = state;
  const months = lastTwelveMonths();
  const available = months.filter(month => saved.includes(month));
  const reports = new Map();
  byId('trend-status').textContent = 'Loading spending history…';
  try {
    for (let index = 0; index < available.length; index += 4) {
      if (generation !== trendGeneration) return;
      const batch = await Promise.all(available.slice(index, index + 4).map(async month =>
        [month, summarize(await monthRecords(month, lastSync))]));
      for (const [month, monthly] of batch) reports.set(month, monthly);
    }
    if (generation !== trendGeneration) return;
    byId('trend-chart').hidden = false;
    renderTrend({period: byId('trend-period'), details: byId('trend-details'), columns: byId('trend-columns'),
      scale: byId('trend-scale'), scroller: byId('trend-scroll'), legendNode: byId('trend-legend')},
    summarizeTrend(months, reports), month => chooseMonth(month, true), byId('month').value);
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
  byId('all-groups').textContent = category ? `← ${group.name}` : '← All categories';
  byId('spending-title').textContent = group?.name ?? 'Spending by category';
  byId('spending-chart').hidden = segments.length === 0;
  byId('chart-caption').textContent = category?.name ?? (group ? group.name : tag || 'Categorized spending');
  byId('chart-amount').textContent = amount(category?.cents ?? chartTotal);
  drawDonut(byId('donut'), segments, category?.name);
  const legend = byId('chart-legend');
  legend.replaceChildren();
  for (const [index, segment] of segments.entries()) {
    const item = element('li');
    const button = element('button', undefined, 'chart-key');
    button.dataset.name = segment.name;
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
    (item.category === reviewCategory && selected !== 'internal') ||
    (item.kind === 'internal' && selected !== 'uncategorized')
  )).sort((a, b) => Number(b.category === reviewCategory) - Number(a.category === reviewCategory) ||
    a.cents - b.cents || byDate(a, b));
  const list = byId('review-rows');
  list.replaceChildren();
  for (const item of rows.slice(0, reviewLimit)) {
    const row = transactionRow(item);
    const controls = element('div', undefined, 'transaction-actions');
    const internal = item.kind === 'internal';
    if (item.category === reviewCategory) controls.append(element('span', 'Needs review', 'review-badge awaiting-category'));
    if (internal || item.possible) controls.append(element('span', internal ? 'Internal transfer' : 'Possible transfer', 'review-badge'));
    if (!internal) {
      const select = element('select', undefined, 'charge-category');
      select.setAttribute('aria-label', `Category for ${item.party || item.description || 'bank transaction'}`);
      select.add(new Option(item.manualCategory ? 'Use automatic category' : `Automatic · ${item.category}`, ''));
      for (const [group, rules] of categoryOptions) {
        const options = element('optgroup');
        options.label = group;
        for (const {category} of rules) options.append(new Option(category, category));
        select.append(options);
      }
      select.value = item.manualCategory ?? '';
      select.addEventListener('change', () => {
        const category = select.value || null;
        select.value = item.manualCategory ?? '';
        saveReview('/api/category-review', item.index, {category});
      });
      controls.append(select);
    }
    const toggle = element('button', internal ? 'Count as spending' : 'Mark as internal');
    toggle.addEventListener('click', () => saveReview('/api/transfer-review', item.index, {decision: !internal}));
    controls.append(toggle);
    if (item.decision !== undefined) {
      const reset = element('button', 'Reset transfer decision', 'subtle');
      reset.addEventListener('click', () => saveReview('/api/transfer-review', item.index, {decision: null}));
      controls.append(reset);
    }
    row.append(controls);
    list.append(row);
  }
  byId('review-empty').hidden = rows.length > 0;
  byId('review-empty').textContent = selected === 'uncategorized' ? 'No charges need categorizing this month.'
    : selected === 'internal' ? 'No internal transfers this month.' : 'No uncategorized charges or internal transfers this month.';
  byId('show-review-rows').hidden = rows.length <= reviewLimit;
}

function render() {
  report = summarize(currentRecords);
  const select = byId('tag-filter');
  const previous = select.value;
  const tags = [...new Set(report.transactions.flatMap(item => item.tags))].sort((a, b) => a.localeCompare(b));
  select.replaceChildren(new Option('All tags', ''), ...tags.map(tag => new Option(tag, tag)));
  if (tags.includes(previous)) select.value = previous;
  select.disabled = tags.length === 0;
  renderChart();
  const {needsReview, reviewTotal, categorizedTotal} = report;
  byId('review-count').textContent = needsReview.length;
  byId('review-summary-status').textContent = needsReview.length
    ? `${needsReview.length} uncategorized ${needsReview.length === 1 ? 'charge' : 'charges'} · ${amount(reviewTotal)}`
    : 'No charges need categorizing this month.';
  byId('empty').hidden = categorizedTotal > 0;
  byId('empty').textContent = state.lastSync ? 'No categorized spending to show for this month.' : 'Connect your bank to see your spending.';
  byId('transferred').textContent = report.internalTotal ? `${amount(report.internalTotal)} in internal transfers excluded.` : '';
  const pendingTransfers = needsReview.reduce((total, item) => item.possible ? total - item.cents : total, 0);
  byId('pending-transfers').textContent = pendingTransfers
    ? `${amount(pendingTransfers)} in possible transfers awaiting review.` : '';
  if (byId('review-dialog').open) renderReview();
}

function saveReview(path, index, change) {
  const month = byId('month').value;
  return work('Saving charge review…', async () => {
    const result = await request(path, {month, revision: state.lastSync, index, ...change});
    invalidateReports(month);
    await loadMonth();
    show(result.message, false, 'review-status');
    updateTrend();
  }, 'review-status').then(() => {
    if (byId('review-dialog').open && document.activeElement === document.body)
      (byId('review-rows').querySelector('select, button') ?? byId('close-review')).focus();
  });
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

for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => byId(button.dataset.close).close());
async function loadBankOptions() {
  const select = byId('bank-name');
  select.replaceChildren(new Option('Choose a Spanish bank', ''));
  const {banks} = await request('/api/banks');
  for (const bank of banks) select.add(new Option(bank, bank));
  if (banks.length === 1) select.value = banks[0];
  if (!banks.length) show('No Spanish bank is available for this application right now.', true, 'connect-status');
}

function showAccountSelection() {
  const select = byId('bank-account');
  select.replaceChildren(new Option('Choose an account', ''));
  for (const [index, label] of state.selection.labels.entries()) select.add(new Option(label, String(index)));
  show('', false, 'bank-account-status');
  updateButtons();
  byId('bank-account-dialog').showModal();
}

byId('open-connect').addEventListener('click', () => {
  if (state.selection) { showAccountSelection(); return; }
  byId('bank-setup').hidden = state.bankReady;
  byId('bank-choice').hidden = !state.bankReady;
  byId('authorize').hidden = !state.bankReady;
  byId('connection-details').open = !state.bankReady;
  show('', false, 'connect-status');
  byId('connect-dialog').showModal();
  if (state.bankReady) work('Loading Spanish banks…', async () => {
    show('', false, 'connect-status');
    await loadBankOptions();
  }, 'connect-status');
});
byId('sign-out').addEventListener('click', () => work('Signing out…', async () => {
  const response = await fetch('/auth/passkey/logout', {method: 'POST'});
  if (!response.ok) throw new Error('BankExpenses could not finish signing out. Try again.');
  location.replace('/');
}));
byId('authorize').addEventListener('click', () => work('Opening bank approval…', async () => {
  const {url} = await request('/api/connect', {bank: byId('bank-name').value});
  window.location.assign(url);
}, 'connect-status'));
async function copyField(field, target, label) {
  const input = byId(field);
  try { await navigator.clipboard.writeText(input.value); show(`${label} copied.`, false, target); }
  catch { input.select(); show(`Copy the selected ${label.toLowerCase()}.`, false, target); }
}
byId('copy-callback').addEventListener('click', () => copyField('callback', 'connect-status', 'Redirect URL'));
byId('copy-privacy').addEventListener('click', () => copyField('privacy-url', 'connect-status', 'Privacy URL'));
byId('copy-certificate').addEventListener('click', () => copyField('public-certificate', 'connect-status', 'Public certificate'));
byId('copy-invite').addEventListener('click', () => copyField('invite-link', 'invite-status', 'Invitation link'));
byId('open-invite').addEventListener('click', () => {
  byId('invite-link').value = '';
  byId('copy-invite').disabled = true;
  show('', false, 'invite-status');
  byId('invite-dialog').showModal();
});
byId('generate-invite').addEventListener('click', () => work('Creating an invitation…', async () => {
  const {url} = await request('/api/invite', {});
  byId('invite-link').value = url;
  byId('copy-invite').disabled = false;
  show('Send this link privately to the person you want to invite.', false, 'invite-status');
}, 'invite-status'));
byId('prepare-certificate').addEventListener('click', () => work('Creating your public certificate…', async () => {
  const {certificate} = await request('/api/bank-certificate', {});
  byId('public-certificate').value = certificate;
  byId('certificate-fields').hidden = false;
  show('Copy this public certificate for your Enable Banking application.', false, 'connect-status');
}, 'connect-status'));
byId('save-application').addEventListener('click', () => work('Checking your Enable Banking application…', async () => {
  const {ready} = await request('/api/bank-application', {applicationId: byId('application-id').value.trim()});
  state.bankReady = ready;
  byId('bank-setup').hidden = true;
  byId('bank-choice').hidden = false;
  byId('authorize').hidden = false;
  byId('connection-details').open = false;
  show('', false, 'connect-status');
  await loadBankOptions();
}, 'connect-status'));
byId('bank-name').addEventListener('change', updateButtons);
byId('bank-account').addEventListener('change', updateButtons);
byId('confirm-bank-account').addEventListener('click', () => work('Saving this account…', async () => {
  const {extendedHistory} = await request('/api/bank-account', {
    index: Number(byId('bank-account').value), nonce: state.selection.nonce,
  });
  location.replace(extendedHistory ? '/?approval=history' : '/?approval=connected');
}, 'bank-account-status'));
byId('month').addEventListener('change', event => chooseMonth(event.currentTarget.value));
byId('tag-filter').addEventListener('change', () => {
  chartGroup = chartCategory = undefined;
  renderChart();
});
byId('all-groups').addEventListener('click', () => {
  const previous = chartCategory ?? chartGroup;
  if (!chartCategory) chartGroup = undefined;
  chartCategory = undefined;
  renderChart();
  [...byId('chart-legend').querySelectorAll('button')].find(button => button.dataset.name === previous)?.focus();
});
byId('show-category-rows').addEventListener('click', () => { categoryLimit += pageSize; renderChart(); });
const reviewDialog = byId('review-dialog');
let pressedReviewBackdrop = false;

function onReviewBackdrop(event) {
  if (event.target !== reviewDialog) return false;
  const {left, top, right, bottom} = reviewDialog.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
}

reviewDialog.addEventListener('pointerdown', event => {
  pressedReviewBackdrop = event.isPrimary && event.button === 0 && onReviewBackdrop(event);
});
reviewDialog.addEventListener('pointercancel', () => { pressedReviewBackdrop = false; });
reviewDialog.addEventListener('click', event => {
  const dismiss = pressedReviewBackdrop && onReviewBackdrop(event);
  pressedReviewBackdrop = false;
  if (dismiss) reviewDialog.close();
});
byId('open-review').addEventListener('click', () => {
  pressedReviewBackdrop = false;
  reviewLimit = pageSize;
  byId('review-filter').value = 'all';
  show('', false, 'review-status');
  renderReview();
  reviewDialog.showModal();
});
byId('review-filter').addEventListener('change', () => { reviewLimit = pageSize; renderReview(); });
byId('show-review-rows').addEventListener('click', () => { reviewLimit += pageSize; renderReview(); });
byId('refresh-history').addEventListener('click', () => work('Refreshing recent bank history…', async () => {
  const result = await request('/api/sync', {refreshHistory: true});
  await load();
  show(result.message, false, 'review-status');
}, 'review-status'));
async function syncFromBank(options = {}) {
  const button = byId('sync');
  button.textContent = 'Syncing…';
  button.setAttribute('aria-busy', 'true');
  try {
    const result = await request('/api/sync', options);
    await load();
    if (options.extendedHistory) show(result.message);
  } finally {
    button.textContent = 'Sync now';
    button.removeAttribute('aria-busy');
  }
}
byId('sync').addEventListener('click', () => work('', () => syncFromBank()));
byId('download').addEventListener('click', () => work('Preparing your Excel workbook…', async () => {
  const {workbook} = await import('./excel.js');
  const months = [];
  for (let index = 0; index < state.months.length; index += 4) {
    months.push(...await Promise.all(state.months.slice(index, index + 4).map(async month =>
      [month, await request(`/api/month?${new URLSearchParams({month, revision: state.lastSync})}`)])));
  }
  const blob = new Blob(workbook(months, state.lastSync), {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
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

work('', async () => {
  await load();
  const approval = new URLSearchParams(location.search).get('approval');
  if (approval) history.replaceState(null, '', '/');
  if (approval === 'history') {
    await syncFromBank({extendedHistory: true});
  } else if (approval === 'choose' && state.selection) showAccountSelection();
  else if (approval === 'connected') show('Bank approved. Select Sync now to fetch transactions.');
  else if (approval === 'retry' || approval === 'choose') show('Approval could not be completed. Open Connect bank to try again.', true);
  else show('');
});
