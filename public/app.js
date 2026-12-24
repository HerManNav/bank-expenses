import { reviewCategory, spendingSegments } from './spending-view.js';
import { categoryRule, DEFAULT_RULES } from './categories.js';
import { calculateReport, calculateWorkbook } from './report-client.js';
import { donutHit, donutSlices, drawDonut } from './chart.js';
import { chartColor } from './chart-palette.js';
import { lastTwelveMonths, renderTrend, summarizeTrend } from './trend.js';
import { isPaypalBank } from './transaction-text.js';

const byId = id => document.getElementById(id);
const euros = new Intl.NumberFormat(undefined, {style: 'currency', currency: 'EUR'});
const monthFormat = new Intl.DateTimeFormat(undefined, {month: 'long', year: 'numeric', timeZone: 'UTC'});
const localDate = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeZone: 'Europe/Madrid'});
const localTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Madrid'});
const percent = new Intl.NumberFormat(undefined, {style: 'percent', maximumFractionDigits: 1});
const amount = cents => euros.format(cents / 100);
const pageSize = 25;
const categoryOptions = Map.groupBy(DEFAULT_RULES.filter(rule => rule.category !== 'PayPal').sort((a, b) =>
  a.group.localeCompare(b.group) || a.category.localeCompare(b.category)), rule => rule.group);
const monthRequests = new Map();
const donut = byId('donut');
const gmailImportFrame = byId('gmail-import-frame');
const defaultView = {month: '', group: undefined, category: undefined, selectedCategory: undefined,
  excluded: [], hideExcluded: false, average: true};
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const workspaceId = new URLSearchParams(location.search).get('workspace') ?? '';
history.scrollRestoration = 'manual';
let state;
let currentRecords = [];
let report;
let busy = false;
let chartView = defaultView;
let chartSlices = [];
let donutStyles = new Map();
let donutFrame;
let chartHighlight;
let chartRestore;
let categoryLimit = pageSize;
let categoryMotion;
let paypalBreakdown;
let summaryMotion;
let chartPositionFrame;
let reviewLimit = pageSize;
let investmentLimit = pageSize;
let trendVisible = false;
let trendGeneration = 0;
let trendData;
let bankAssignment;
const selectedLeaf = () => chartView.selectedCategory ?? chartView.category;

function show(message, error = false, target = 'status') {
  const element = byId(target);
  element.textContent = message ?? '';
  element.classList.toggle('error', error);
}

async function request(path, data, accountWorkspace = workspaceId) {
  const options = data === undefined ? {} : {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(data)};
  const url = new URL(path, location.origin);
  if (accountWorkspace && url.pathname !== '/api/workspaces') {
    url.pathname = `/api/workspace/${accountWorkspace}/${url.pathname.slice('/api/'.length)}`;
  }
  const response = await fetch(url, {...options, cache: 'no-store', credentials: 'same-origin'});
  if (response.status === 403 || response.redirected) throw new Error('Your sign-in may have expired. Reload the page to sign in again.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'BankExpenses could not finish this action.');
  return result;
}

function updateButtons() {
  const approved = state?.expires && Date.parse(state.expires) > Date.now();
  byId('active-workspace').disabled = busy || !state;
  byId('new-workspace').disabled = busy || !state;
  byId('rename-workspace').disabled = busy || !state;
  byId('create-workspace').disabled = busy;
  byId('sync').disabled = busy || !approved;
  byId('open-connect').disabled = busy || !state;
  byId('open-review').disabled = busy || !currentRecords.length;
  byId('download').disabled = busy || !state?.lastSync;
  byId('refresh-history').disabled = busy || !approved;
  byId('check-transfer-concepts').disabled = busy || !approved;
  byId('import-transfer-concepts').disabled = busy || !state?.months.length;
  for (const id of ['generate-invite', 'prepare-certificate', 'save-application']) byId(id).disabled = busy;
  byId('review-filter').disabled = busy || !currentRecords.length;
  byId('authorize').disabled = busy || !state?.bankReady || !byId('bank-name').value;
  byId('confirm-bank-account').disabled = busy || !state?.selection || !byId('bank-account').value;
  for (const select of byId('bank-assignments').querySelectorAll('select')) select.disabled = busy || select.dataset.blocked === 'true';
  byId('save-bank-assignments').disabled = busy || !selectedAssignments().length;
  byId('choose-other-bank').disabled = busy;
  byId('copy-callback').disabled = !state;
  for (const id of ['receipt-enable', 'receipt-copy', 'receipt-check', 'receipt-disable']) byId(id).disabled = busy;
  byId('month').disabled = busy || !state?.months.length;
  byId('trend-hide-excluded').disabled = busy;
  for (const control of document.querySelectorAll('#review-rows button, #review-rows select, #category-transactions button, ' +
    '#category-transactions select, #investment-rows select')) {
    if (!control.closest('.paypal-controls')) control.disabled = busy;
  }
  for (const control of byId('review-rows').querySelectorAll('fieldset')) control.disabled = busy;
  byId('open-paypal-review').disabled = busy;
  byId('open-bizum-review').disabled = busy;
  byId('connect-paypal').disabled = busy;
}

async function load(view = chartView) {
  invalidateReports();
  const selector = byId('month');
  state = await request('/api/status');
  const workspaces = byId('active-workspace');
  workspaces.replaceChildren(...(state.workspaces ?? [{id: '', name: 'Main account'}])
    .map(({id, name}) => new Option(name, id)));
  workspaces.value = workspaceId;
  byId('workspace-bank').textContent = state.bank ?? 'No bank linked';
  byId('connection').textContent = state.expires ? Date.parse(state.expires) > Date.now()
    ? `${state.bank} approved until ${localDate.format(new Date(state.expires))}` : 'Renew approval' : 'Ready to connect';
  byId('last-sync').textContent = state.lastSync ? localTime.format(new Date(state.lastSync)) : 'No sync yet';
  byId('open-invite').hidden = !state.owner || state.canInvite === false;
  byId('callback').value = state.callback;
  byId('privacy-url').value = `${location.origin}/privacy.html`;
  selector.replaceChildren();
  if (!state.months.length) selector.add(new Option('No months available', ''));
  for (const month of state.months) selector.add(new Option(monthFormat.format(new Date(`${month}-01T00:00:00Z`)), month));
  if (state.months.includes(view.month)) selector.value = view.month;
  await loadMonth({...view, month: selector.value});
  updateTrend();
}

function invalidateReports(month) {
  if (month) monthRequests.delete(month);
  else monthRequests.clear();
  if (!month || month === paypalBreakdown?.month) paypalBreakdown = undefined;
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

function monthReport(month, revision = state.lastSync) {
  const records = monthRecords(month, revision);
  const entry = monthRequests.get(month);
  entry.report ??= records.then(calculateReport).catch(error => {
    entry.report = undefined;
    throw error;
  });
  return entry.report;
}

async function loadMonth(view = chartView, source) {
  const [records, summary] = view.month ? await Promise.all([monthRecords(view.month), monthReport(view.month)])
    : [[], await calculateReport([])];
  const monthChanged = Boolean(report) && chartView.month !== view.month;
  keepChartPosition(source, () => {
    chartView = view;
    byId('month').value = view.month;
    currentRecords = records;
    report = summary;
    render(monthChanged);
  });
}

function keepChartPosition(source, render) {
  cancelAnimationFrame(chartPositionFrame);
  const position = scrollY;
  if (!position) {
    render();
    return;
  }
  const trend = byId('trend-panel');
  const trendBounds = trend.getBoundingClientRect();
  const pie = byId('spending-panel');
  const pieBounds = pie.getBoundingClientRect();
  const pieVisible = pieBounds.top < innerHeight && pieBounds.bottom > 0;
  const trendInView = trendBounds.top < (source === 'trend' ? innerHeight : innerHeight / 2) && trendBounds.bottom > 0;
  const anchorTrend = trendInView && (source !== 'pie' || !pieVisible);
  const anchor = anchorTrend ? trend : pie;
  const {top, bottom} = anchor.getBoundingClientRect();
  render();
  const target = top < innerHeight && bottom > 0 ? anchor.getBoundingClientRect().top + scrollY - top : position;
  window.scrollTo({top: target, behavior: 'instant'});
  if (!anchorTrend || (!summaryMotion && !categoryMotion)) return;

  let lastY = scrollY;
  let lastTop = trend.getBoundingClientRect().top + lastY;
  const followTrend = () => {
    const maxY = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    if (Math.abs(scrollY - Math.min(lastY, maxY)) > 2) return;
    const currentTop = trend.getBoundingClientRect().top + scrollY;
    window.scrollTo({top: lastY + currentTop - lastTop, behavior: 'instant'});
    lastTop = currentTop;
    lastY = scrollY;
    if (summaryMotion || categoryMotion) chartPositionFrame = requestAnimationFrame(followTrend);
  };
  chartPositionFrame = requestAnimationFrame(followTrend);
}

function workspaceLocation(id = workspaceId, approval) {
  const query = new URLSearchParams();
  if (id) query.set('workspace', id);
  if (approval) query.set('approval', approval);
  return query.size ? `/?${query}` : '/';
}

function saveChartView(replace = false) {
  if (replace) history.replaceState({spending: chartView}, '', workspaceLocation());
  else history.pushState({spending: chartView}, '');
}

function restoreChartView(saved) {
  const view = {...defaultView, ...saved};
  delete view.tag;
  if (view.category === 'PayPal' || view.selectedCategory === 'PayPal') {
    view.group = view.category = view.selectedCategory = undefined;
  }
  const currentName = name => categoryRule(name)?.category ?? name;
  return {...view, category: currentName(view.category), selectedCategory: currentName(view.selectedCategory),
    excluded: view.excluded.map(currentName)};
}

function navigateCharts(view, {restore = false, source, focus} = {}) {
  if (!state) return;
  if (busy) {
    if (restore) chartRestore = view;
    return;
  }
  const next = {...defaultView, ...view, month: state.months.includes(view.month) ? view.month : state.months[0] ?? ''};
  categoryLimit = pageSize;
  if (next.month === chartView.month) {
    keepChartPosition(source, () => {
      chartView = next;
      renderCharts();
    });
    if (!restore) saveChartView();
    focus?.()?.focus({preventScroll: true});
  } else {
    reviewLimit = investmentLimit = pageSize;
    byId('review-filter').value = 'all';
    byId('month').value = chartView.month;
    work('', async () => {
      await loadMonth(next, source);
      if (!restore && !chartRestore) saveChartView();
      focus?.()?.focus({preventScroll: true});
    });
  }
}

function renderCharts(monthChanged) {
  renderChart(monthChanged);
  renderTrendView();
}

function trendEntry(name) {
  return [...byId('trend-legend').children].find(item => item.dataset.name === name)?.querySelector('.trend-toggle');
}

function toggleTrendSegment(name, include) {
  const excluded = new Set(chartView.excluded);
  const names = chartView.group ? [name] : DEFAULT_RULES.filter(rule => rule.group === name).map(rule => rule.category);
  for (const category of names) {
    if (include) excluded.delete(category);
    else excluded.add(category);
  }
  navigateCharts({...chartView, excluded: [...excluded]}, {source: 'trend', focus: () => trendEntry(name)});
}

function adjacentTrendMonth(step) {
  if (!state) return;
  const months = trendData?.months ?? lastTwelveMonths();
  const current = chartView.month;
  return step < 0 ? months.findLast(month => month < current && state.months.includes(month)) :
    months.find(month => month > current && state.months.includes(month));
}

function selectTrendMonth(month, source = 'trend') {
  if (!month || month === chartView.month) return;
  const focus = source === 'trend' ? () => byId('trend-columns').querySelector(`button[data-month="${month}"]`) : undefined;
  navigateCharts({...chartView, month}, {
    source, focus,
  });
}

function renderTrendView() {
  if (!trendData) return;
  const {months, reports} = trendData;
  const {group, category, month, average, hideExcluded} = chartView;
  byId('trend-title').textContent = category ?? group ?? 'Spending over the last 12 months';
  const back = byId('trend-back');
  back.hidden = !group;
  back.textContent = category ? `← ${group}` : '← All categories';
  byId('trend-average').disabled = false;
  byId('trend-average').setAttribute('aria-pressed', String(average));
  byId('trend-hide-excluded').checked = hideExcluded;
  renderTrend({period: byId('trend-period'), details: byId('trend-details'), columns: byId('trend-columns'),
    scale: byId('trend-scale'), scroller: byId('trend-scroll'), legendNode: byId('trend-legend'),
    averageNote: byId('trend-average-note')}, summarizeTrend(months, reports, chartView), {
    onMonth: selectTrendMonth, selectedMonth: month,
    subgroup: Boolean(group), showAverage: average, hideExcluded,
    onDrill: category ? null : name => selectSegment(name, 'trend'),
    onToggle: toggleTrendSegment,
  });
  markHighlighted(chartHighlight);
}

async function updateTrend() {
  if (!trendVisible || !state) return;
  const generation = ++trendGeneration;
  const {months: saved, lastSync} = state;
  const months = lastTwelveMonths();
  const available = months.filter(month => saved.includes(month));
  const reports = new Map();
  const status = byId('trend-status');
  keepChartPosition(undefined, () => { status.textContent = 'Loading spending history…'; });
  try {
    for (let index = 0; index < available.length; index += 4) {
      if (generation !== trendGeneration) return;
      const batch = await Promise.all(available.slice(index, index + 4).map(async month =>
        [month, await monthReport(month, lastSync)]));
      for (const [month, monthly] of batch) reports.set(month, monthly);
    }
    if (generation !== trendGeneration) return;
    keepChartPosition(undefined, () => {
      byId('trend-chart').hidden = false;
      trendData = {months, reports};
      renderTrendView();
      status.textContent = '';
    });
  } catch (error) {
    if (generation === trendGeneration) keepChartPosition(undefined, () => {
      status.textContent = error.message || 'Could not load spending history.';
    });
  }
}

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function renderChart(monthChanged = false) {
  const summary = byId('spending-summary');
  const from = (monthChanged || summaryMotion) && !reduceMotion.matches ? summary.getBoundingClientRect().height : null;
  summaryMotion?.cancel();
  summaryMotion = undefined;
  const {group, category: filter, excluded} = chartView;
  const category = selectedLeaf();
  const segments = spendingSegments(report, chartView);
  const chartTotal = segments.reduce((sum, item) => sum + item.cents, 0);
  byId('all-groups').hidden = !group;
  byId('all-groups').title = filter ? `Back to ${group}` : category ? 'Clear charge selection' : 'Back to all categories';
  byId('all-groups').setAttribute('aria-label', byId('all-groups').title);
  byId('spending-title').textContent = filter ?? group ?? 'Spending by category';
  byId('spending-chart').hidden = segments.length === 0 && !group;
  byId('empty').hidden = !byId('spending-chart').hidden;
  byId('empty').textContent = state.lastSync ? 'No categorized spending to show for this month and filter.' : 'Connect a bank or supported payment account to see your spending.';
  byId('chart-caption').textContent = filter ?? group ?? 'Categorized spending';
  byId('chart-amount').textContent = amount(chartTotal);
  chartSlices = donutSlices(segments.filter(item => item.cents).map(item => ({
    ...item, color: chartColor(item.name, Boolean(group)),
  })));
  chartHighlight = category;
  donut.style.cursor = '';
  cancelAnimationFrame(donutFrame);
  donutStyles = sliceStyles(category);
  drawDonut(donut, chartSlices, donutStyles);
  const legend = byId('chart-legend');
  legend.replaceChildren();
  for (const segment of segments) {
    const item = element('li');
    const button = element('button', undefined, segment.cents ? 'chart-key' : 'chart-key muted');
    button.dataset.name = segment.name;
    if (group) {
      button.setAttribute('aria-controls', 'category-details');
      button.setAttribute('aria-expanded', String(Boolean(segment.cents) && segment.name === category));
    }
    if (segment.excludedCents) button.title = `${amount(segment.excludedCents)} excluded`;
    const swatch = element('span', undefined, 'chart-swatch');
    swatch.style.backgroundColor = segment.cents ? chartColor(segment.name, Boolean(group)) : '#aab1b0';
    const name = element('span', segment.name, 'chart-name');
    const value = element('strong', amount(segment.cents), 'chart-value');
    const portion = element('span', segment.cents ? percent.format(segment.cents / chartTotal) : 'Excluded', 'chart-share');
    button.append(swatch, name, value, portion);
    button.addEventListener('click', () => selectSegment(segment.name, 'pie'));
    item.append(button);
    legend.append(item);
  }
  markHighlighted(category);
  const categoryRows = category && !excluded.includes(category) ? report.transactions.filter(item =>
    item.kind === 'spending' && item.group === group && item.category === category).sort(byDate) : [];
  renderCategoryRows(category, categoryRows);
  if (from === null) return;
  const to = summary.getBoundingClientRect().height;
  if (Math.abs(from - to) < 1) return;
  const motion = summary.animate({height: [`${from}px`, `${to}px`], overflow: ['clip', 'clip']},
    {duration: 280, easing: 'ease-in-out', fill: 'backwards'});
  summaryMotion = motion;
  motion.onfinish = () => { if (summaryMotion === motion) summaryMotion = undefined; };
}

function renderCategoryRows(category, rows) {
  const panel = byId('category-details');
  const opening = rows.length > 0;
  if (!opening && panel.hidden) return;
  const from = panel.getBoundingClientRect().height;
  categoryMotion?.cancel();
  categoryMotion = undefined;
  panel.classList.add('resizing');
  panel.style.height = `${from}px`;
  panel.inert = true;
  if (opening) {
    panel.hidden = false;
    byId('category-title').textContent = category;
    byId('category-transactions').replaceChildren(...rows.slice(0, categoryLimit).map(item => {
      const row = transactionRow(item);
      const reviewableTransfer = !item.paypal && (item.transfer || item.decision !== undefined);
      if (item.manualCategory || reviewableTransfer) {
        const controls = element('div', undefined, 'transaction-actions');
        if (item.manualCategory) controls.append(chargeCategorySelect(item));
        if (reviewableTransfer) controls.append(transferReviewButton(item));
        row.append(controls);
      }
      return row;
    }));
    byId('show-category-rows').hidden = rows.length <= categoryLimit;
  }
  const to = opening ? byId('category-content').getBoundingClientRect().height : 0;
  const finish = () => {
    panel.hidden = !opening;
    panel.style.removeProperty('height');
    panel.classList.remove('resizing');
    panel.inert = !opening;
    if (!opening) {
      byId('category-title').textContent = '';
      byId('category-transactions').replaceChildren();
    }
  };
  if (reduceMotion.matches || Math.abs(from - to) < 1) { finish(); return; }
  const motion = panel.animate([{height: `${from}px`}, {height: `${to}px`}],
    {duration: opening ? 300 : 240, easing: opening ? 'ease-in-out' : 'cubic-bezier(.22,.7,.26,1)', fill: 'both'});
  categoryMotion = motion;
  motion.onfinish = () => {
    if (categoryMotion !== motion) return;
    finish();
    motion.cancel();
    categoryMotion = undefined;
  };
}

function legendButton(name) {
  return [...byId('chart-legend').querySelectorAll('button')].find(button => button.dataset.name === name);
}

function markHighlighted(name) {
  for (const entry of document.querySelectorAll('#chart-legend [data-name], #trend-legend [data-name], .trend-segment')) {
    entry.classList.toggle('highlighted', Boolean(name) && (entry.dataset.name ?? entry.dataset.category) === name);
  }
}

function sliceStyles(name) {
  const hasSlice = chartSlices.some(slice => slice.name === name);
  return new Map(chartSlices.map(slice => [slice.name, {
    alpha: hasSlice && slice.name !== name ? 0.36 : 1,
    emphasis: slice.name === name ? 1 : 0,
  }]));
}

function highlightSlice(name = selectedLeaf()) {
  if (chartHighlight === name) return;
  chartHighlight = name;
  markHighlighted(name);
  cancelAnimationFrame(donutFrame);
  const from = donutStyles;
  const target = sliceStyles(name);
  const started = performance.now();
  function animate(now) {
    const progress = reduceMotion.matches ? 1 : Math.min(1, (now - started) / 160);
    const ease = 1 - (1 - progress) ** 3;
    donutStyles = new Map([...target].map(([key, end]) => {
      const start = from.get(key) ?? {alpha: 1, emphasis: 0};
      return [key, {alpha: start.alpha + (end.alpha - start.alpha) * ease,
        emphasis: start.emphasis + (end.emphasis - start.emphasis) * ease}];
    }));
    drawDonut(donut, chartSlices, donutStyles);
    if (progress < 1) donutFrame = requestAnimationFrame(animate);
  }
  donutFrame = requestAnimationFrame(animate);
}

function sliceAt(event) {
  const {left, top, width, height} = donut.getBoundingClientRect();
  return donutHit(chartSlices, (event.clientX - left) * 2 / width - 1, (event.clientY - top) * 2 / height - 1,
    chartHighlight);
}

function selectSegment(name, source) {
  const {group, category} = chartView;
  if (group && selectedLeaf() === name && (source === 'pie' || category)) return drillUp(source);
  const next = group ? {...chartView, category: source === 'trend' ? name : undefined,
    selectedCategory: source === 'pie' ? name : undefined} : {...chartView, group: name};
  navigateCharts(next, {source, focus: () => {
    if (source === 'trend') return byId('trend-back');
    return group ? legendButton(name) : byId('all-groups');
  }});
}

function drillUp(source) {
  const {group, category} = chartView;
  if (!group) return;
  const leaf = source === 'trend' ? category : selectedLeaf();
  const previous = leaf ?? group;
  navigateCharts({...chartView, category: undefined, selectedCategory: undefined, group: leaf ? group : undefined}, {
    source, focus: () => source === 'trend' ? trendEntry(previous) : legendButton(previous),
  });
}

function byDate(a, b) { return b.date.localeCompare(a.date); }

function transactionRow(item) {
  const row = element('li', undefined, 'transaction-row');
  const description = element('div', undefined, 'transaction-description');
  if (!item.paypal && item.cents < 0 && (item.transfer || item.kind === 'internal')) {
    description.append(element('strong', item.party ? `Recipient: ${item.party}` : 'Bank transfer'));
    if (item.description && item.description !== item.party)
      description.append(element('p', `Bank description: ${item.description}`));
  } else {
    description.append(element('strong', item.party || item.description || 'Bank transaction'));
    if (item.party && item.description && item.description !== item.party) description.append(element('p', item.description));
  }
  if (item.transferConcept) description.append(element('p', `Concept: ${item.transferConcept}`));
  const secondary = element('div', undefined, 'transaction-meta');
  secondary.append(element('span', monthDay(item.date)));
  for (const tag of item.tags) secondary.append(element('span', tag, 'tag'));
  if (item.kind === 'investment') secondary.append(element('span', item.category, 'tag'));
  description.append(secondary);
  row.append(description, element('strong', amount(item.kind === 'investment' ? item.cents : Math.abs(item.cents)), 'transaction-amount'));
  return row;
}

function transferReviewButton(item) {
  const internal = item.kind === 'internal';
  const button = element('button', internal ? 'Count as spending' : 'Mark as internal');
  button.addEventListener('click', () => saveReview('/api/transfer-review', item.index, {decision: !internal}));
  return button;
}

function chargeCategorySelect(item) {
  const select = element('select', undefined, 'charge-category');
  select.setAttribute('aria-label', `Category for ${item.party || item.description || 'bank transaction'}`);
  const automatic = item.manualCategory ? 'Use automatic category' : `Automatic · ${item.category}`;
  select.add(new Option(item.kind === 'internal' ? 'Choose a category to include this transfer' : automatic, ''));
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
  return select;
}

function monthDay(date) {
  return localDate.format(new Date(`${date}T12:00:00Z`));
}

function renderPaypalBreakdown(visible) {
  byId('paypal-breakdown').hidden = !visible;
  if (!visible) {
    paypalBreakdown = undefined;
    return;
  }
  const month = chartView.month;
  if (paypalBreakdown?.month !== month) {
    const loading = {month};
    paypalBreakdown = loading;
    const query = new URLSearchParams({month, revision: state.lastSync});
    loading.pending = request(`/api/paypal-breakdown?${query}`).then(result => {
      if (paypalBreakdown !== loading) return;
      paypalBreakdown = {...result, month, rows: new Map(result.rows.map(row => [row.index, row]))};
      if (reviewDialog.open) renderReview();
    }).catch(error => {
      if (paypalBreakdown !== loading) return;
      paypalBreakdown = {month, error: error.message};
      renderPaypalBreakdown(true);
    });
  }
  const {source, synced, matched, pending, unmatched, error} = paypalBreakdown;
  byId('connect-paypal').hidden = source !== false;
  const uncategorized = report.transactions.filter(row => row.paypal && row.category === reviewCategory).length;
  show(error || (source === undefined ? 'Checking PayPal matches…' :
    !source ? 'Link PayPal to your Enable Banking application, then connect it as a separate account.' :
    !synced ? 'Sync your PayPal account to look for matching purchases.' :
    `${paypalMatchCounts({matched, pending, unmatched})} · ${uncategorized} still need a category`), Boolean(error), 'paypal-status');
}

function paypalMatchCounts({matched, pending, unmatched}) {
  return `${matched} linked to PayPal activity · ${pending} uncertain matches · ${unmatched} unmatched`;
}

function savePaypalMatch(index, choice, receipt) {
  work('Saving PayPal review…', async () => {
    await request('/api/paypal-review', {month: chartView.month, revision: state.lastSync, index, choice, ...receipt});
    keepChartPosition(undefined, () => { byId('paypal-sync-results').hidden = true; });
    invalidateReports();
    await loadMonth();
    updateTrend();
  }, 'paypal-status');
}

function paypalRow(item) {
  const row = transactionRow(item);
  const review = paypalBreakdown?.rows?.get(item.index);
  if (!review) return row;
  const {match, method, candidates, reviewed, unavailable} = review;
  if (match) {
    const description = row.querySelector('.transaction-description');
    description.append(
      element('p', item.category),
      element('span', reviewed ? 'Confirmed PayPal match' :
        method === 'amount-date' ? 'Matched by amount and date' : 'Matched by reference', 'tag'));
    if (match.monthlyName) description.append(element('span', 'Saved monthly purchase', 'tag'));
  } else if (reviewed) {
    row.querySelector('.transaction-description').append(
      element('p', unavailable ? 'Saved PayPal match is unavailable.' : 'Match declined.'));
  }
  if (!reviewed && !match && !candidates.length) return row;
  const controls = element('fieldset', undefined, 'transaction-actions paypal-controls');
  controls.disabled = busy;
  if (reviewed) {
    const reset = element('button', 'Review again', 'subtle');
    reset.addEventListener('click', () => savePaypalMatch(item.index, 'reset'));
    controls.append(reset);
  } else if (candidates.length) {
    const choices = element('select');
    choices.setAttribute('aria-label', `PayPal match for ${amount(-item.cents)} on ${monthDay(item.date)}`);
    choices.add(new Option('Choose a possible PayPal match', ''));
    for (const candidate of candidates) choices.add(new Option(
      `${candidate.merchant} · ${amount(candidate.cents)} · ${monthDay(candidate.date)}`, candidate.token));
    const confirm = element('button', 'Confirm match', 'subtle');
    confirm.disabled = true;
    choices.addEventListener('change', () => { confirm.disabled = !choices.value; });
    confirm.addEventListener('click', () => savePaypalMatch(item.index, choices.value));
    const dismiss = element('button', 'Decline match', 'subtle');
    dismiss.addEventListener('click', () => savePaypalMatch(item.index, null));
    controls.append(choices, confirm, dismiss);
  } else {
    const dismiss = element('button', 'Decline match', 'subtle');
    dismiss.addEventListener('click', () => savePaypalMatch(item.index, null));
    controls.append(dismiss);
  }
  if (match?.receiptToken && (item.category === reviewCategory || match.receiptName || match.monthlyName)) {
    const name = element('input');
    name.type = 'text';
    name.maxLength = 100;
    name.placeholder = 'Purchase name from PayPal receipt';
    name.setAttribute('aria-label', 'Purchase name from PayPal receipt');
    name.value = match.receiptName ?? '';
    const save = element('button', 'Save purchase name', 'subtle');
    const remember = element('input');
    remember.type = 'checkbox';
    remember.checked = match.rememberMonthly;
    const updateReceiptControls = () => {
      const value = name.value.trim();
      remember.disabled = !value;
      save.disabled = value === (match.receiptName ?? '') && remember.checked === match.rememberMonthly;
    };
    updateReceiptControls();
    name.addEventListener('input', updateReceiptControls);
    remember.addEventListener('change', updateReceiptControls);
    save.addEventListener('click', () => savePaypalMatch(item.index, 'receipt', {
      receiptToken: match.receiptToken, receiptName: name.value.trim(), rememberMonthly: remember.checked,
    }));
    controls.append(name);
    if (match.canRememberMonthly || match.rememberMonthly) {
      const label = element('label', undefined, 'paypal-remember');
      label.title = 'Use the same name when one PayPal charge in a month has the same merchant and amount and is within three days of this billing day.';
      label.append(remember, document.createTextNode('Use for matching monthly payments'));
      controls.append(label);
    }
    controls.append(save);
    if (match.monthlyName) {
      const ignore = element('button', 'Ignore monthly name for this charge', 'subtle');
      ignore.addEventListener('click', () => savePaypalMatch(item.index, 'receipt', {
        receiptToken: match.receiptToken, receiptName: '', rememberMonthly: false,
      }));
      controls.append(ignore);
    }
  }
  row.append(controls);
  return row;
}

function bizumRow(item) {
  const row = transactionRow(item);
  const controls = element('div', undefined, 'transaction-actions');
  const {matched, automatic, candidates} = item.reimbursement;
  for (const credit of matched ? [matched] : candidates) {
    const details = element('div');
    const difference = credit.cents + item.cents;
    const amountDifference = difference
      ? `${amount(Math.abs(difference))} ${difference < 0 ? 'less' : 'more'} than the purchase` : '';
    const description = [monthDay(credit.date), amount(credit.cents), credit.label, amountDifference].filter(Boolean).join(' · ');
    details.append(element('p', `${matched ? (automatic ? 'Automatically matched' : 'Confirmed reimbursement') : 'Possible reimbursement'} · ${description}`));
    for (const [action, label] of matched ? [['undo', 'Undo match']] : [['confirm', 'Confirm match'], ['dismiss', 'Dismiss match']]) {
      const button = element('button', label, 'subtle');
      button.type = 'button';
      button.setAttribute('aria-label', `${label} for ${description}`);
      button.addEventListener('click', () => saveReview('/api/bizum-review', item.index, {token: credit.token, action}));
      details.append(button);
    }
    controls.append(details);
  }
  row.append(controls);
  return row;
}

function renderReview() {
  const selected = byId('review-filter').value;
  const paypal = selected === 'paypal';
  const bizum = selected === 'bizum';
  renderPaypalBreakdown(paypal);
  byId('check-transfer-concepts').hidden = (selected !== 'all' && selected !== 'internal') ||
    !state.bank || isPaypalBank(state.bank);
  byId('transfer-concept-import').hidden = byId('check-transfer-concepts').hidden;
  const rows = report.transactions.filter(item => item.cents < 0 && (
    bizum ? item.reimbursement : paypal ? item.paypal : (item.category === reviewCategory && selected !== 'internal') ||
      (item.kind === 'internal' && selected !== 'uncategorized')
  )).sort((a, b) => Number(b.category === reviewCategory) - Number(a.category === reviewCategory) ||
    a.cents - b.cents || byDate(a, b));
  const list = byId('review-rows');
  list.replaceChildren();
  for (const item of rows.slice(0, reviewLimit)) {
    if (bizum) {
      list.append(bizumRow(item));
      continue;
    }
    const row = paypal ? paypalRow(item) : transactionRow(item);
    const controls = element('div', undefined, 'transaction-actions');
    const internal = item.kind === 'internal';
    if (item.category === reviewCategory) controls.append(element('span', 'Needs review', 'review-badge awaiting-category'));
    if (internal || item.possible) controls.append(element('span', internal ? 'Internal transfer' : 'Possible transfer', 'review-badge'));
    controls.append(chargeCategorySelect(item), transferReviewButton(item));
    if (item.decision !== undefined) {
      const reset = element('button', 'Reset transfer decision', 'subtle');
      reset.addEventListener('click', () => saveReview('/api/transfer-review', item.index, {decision: null}));
      controls.append(reset);
    }
    row.append(controls);
    list.append(row);
  }
  byId('review-empty').hidden = rows.length > 0;
  byId('review-empty').textContent = bizum ? 'No Bizum reimbursements to review this month.' : paypal ? 'No PayPal payments this month.'
    : selected === 'uncategorized' ? 'No charges need categorizing this month.'
    : selected === 'internal' ? 'No internal transfers this month.' : 'No uncategorized charges or internal transfers this month.';
  byId('show-review-rows').hidden = rows.length <= reviewLimit;
}

function renderInvestments() {
  const {investments, invested, returned} = report;
  const month = byId('month').value;
  byId('investment-month').textContent = month ? monthFormat.format(new Date(`${month}-01T00:00:00Z`)) : 'No imported month';
  byId('invested').textContent = amount(invested);
  byId('investment-returns').textContent = amount(returned);
  byId('investment-details').hidden = !investments.length;
  byId('investment-rows').replaceChildren(...investments.toSorted(byDate).slice(0, investmentLimit).map(item => {
    const row = transactionRow(item);
    if (item.manualCategory) {
      const controls = element('div', undefined, 'transaction-actions');
      controls.append(chargeCategorySelect(item));
      row.append(controls);
    }
    return row;
  }));
  byId('show-investment-rows').hidden = investments.length <= investmentLimit;
}

function render(monthChanged) {
  const hasPaypal = !isPaypalBank(state.bank) && report.transactions.some(item => item.paypal);
  byId('open-paypal-review').hidden = byId('paypal-review-option').hidden = !hasPaypal;
  const reimbursements = report.transactions.filter(item => item.reimbursement);
  const pending = reimbursements.filter(item => !item.reimbursement.matched).length;
  const reimbursed = reimbursements.reduce((sum, item) => item.reimbursement.matched ? sum - item.cents : sum, 0);
  const bizumButton = byId('open-bizum-review');
  bizumButton.hidden = byId('bizum-review-option').hidden = !reimbursements.length;
  bizumButton.textContent = pending ? `Review Bizum reimbursements (${pending})` : 'Review Bizum reimbursements';
  byId('bizum-total').hidden = !reimbursed;
  byId('bizum-total').textContent = `${amount(reimbursed)} reimbursed via Bizum and excluded from spending.`;
  if (monthChanged) byId('paypal-sync-results').hidden = true;
  renderCharts(monthChanged);
  renderInvestments();
  const {needsReview, reviewTotal} = report;
  byId('review-count').textContent = needsReview.length;
  byId('review-amount').textContent = amount(reviewTotal);
  byId('review-summary-status').textContent = needsReview.length
    ? `${needsReview.length} uncategorized ${needsReview.length === 1 ? 'charge' : 'charges'} · ${amount(reviewTotal)}`
    : 'No charges need categorizing this month.';
  const excludedTransfers = `${amount(report.internalTotal)} in internal transfers excluded.`;
  byId('internal-transfer-total').textContent = excludedTransfers;
  byId('transferred').textContent = report.internalTotal ? excludedTransfers : '';
  const pendingTransfers = needsReview.reduce((total, item) => item.possible ? total - item.cents : total, 0);
  byId('pending-transfers').textContent = pendingTransfers
    ? `${amount(pendingTransfers)} in possible transfers awaiting review.` : '';
  if (byId('review-dialog').open) renderReview();
}

function saveReview(path, index, change) {
  const month = byId('month').value;
  const status = byId('review-dialog').open ? 'review-status' : 'status';
  return work('Saving charge review…', async () => {
    const result = await request(path, {month, revision: state.lastSync, index, ...change});
    invalidateReports(path === '/api/bizum-review' ? undefined : month);
    await loadMonth();
    show(result.message, false, status);
    updateTrend();
  }, status).then(() => {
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
  finally {
    busy = false;
    updateButtons();
    if (chartRestore) {
      const view = chartRestore;
      chartRestore = undefined;
      navigateCharts(view, {restore: true});
    }
  }
}

for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => byId(button.dataset.close).close());
byId('active-workspace').addEventListener('change', event => location.assign(workspaceLocation(event.currentTarget.value)));
function showWorkspaceForm(rename) {
  const form = byId('workspace-form');
  form.reset();
  form.dataset.mode = rename ? 'rename' : 'create';
  byId('workspace-title').textContent = rename ? 'Rename account' : 'New account';
  byId('create-workspace').textContent = rename ? 'Save name' : 'Create account';
  if (rename) byId('workspace-name').value = byId('active-workspace').selectedOptions[0].textContent;
  show('', false, 'workspace-status');
  byId('workspace-dialog').showModal();
  byId('workspace-name').focus();
  if (rename) byId('workspace-name').select();
}
byId('new-workspace').addEventListener('click', () => showWorkspaceForm(false));
byId('rename-workspace').addEventListener('click', () => showWorkspaceForm(true));
byId('workspace-form').addEventListener('submit', event => {
  event.preventDefault();
  const rename = event.currentTarget.dataset.mode === 'rename';
  work(rename ? 'Saving account name…' : 'Creating account…', async () => {
    const {id, name} = await request(rename ? '/api/workspace-name' : '/api/workspaces',
      {name: byId('workspace-name').value});
    if (rename) {
      byId('active-workspace').selectedOptions[0].textContent = name;
      byId('workspace-dialog').close();
    } else location.assign(workspaceLocation(id));
  }, 'workspace-status');
});

async function loadBankOptions(preferPaypal = false) {
  const select = byId('bank-name');
  select.replaceChildren(new Option('Choose a bank or payment provider', ''));
  const {banks} = await request('/api/banks?all=1');
  for (const bank of banks) select.add(new Option(bank, bank));
  if (preferPaypal) {
    select.value = banks.find(isPaypalBank) ?? '';
    if (!select.value) show('Enable Banking has no PayPal option for this application.', true, 'connect-status');
  } else if (banks.includes(state.bank)) select.value = state.bank;
  else if (banks.length === 1) select.value = banks[0];
  if (!banks.length) show('Enable Banking has no available providers in Spain for this application right now.', true, 'connect-status');
}

function showAccountSelection() {
  const select = byId('bank-account');
  select.replaceChildren(new Option('Choose an account', ''));
  for (const [index, label] of state.selection.labels.entries()) select.add(new Option(label, String(index)));
  show('', false, 'bank-account-status');
  updateButtons();
  byId('bank-account-dialog').showModal();
}

function selectedAssignments() {
  return [...byId('bank-assignments').querySelectorAll('select')].filter(select => select.value).map(select =>
    ({index: Number(select.dataset.index), destination: select.value === 'new' ? 'new' : select.value.slice('workspace:'.length)}));
}

function showBankAssignment(assignment) {
  bankAssignment = assignment;
  byId('bank-assignment-title').textContent = `Assign ${assignment.bank} accounts`;
  const currentAvailable = assignment.workspaces.some(slot => slot.id === workspaceId);
  let useCurrent = currentAvailable;
  const rows = assignment.accounts.map(({label, index, existing, blocked}) => {
    const row = element('div', undefined, 'bank-assignment');
    const caption = element('label', label);
    const select = document.createElement('select');
    select.id = caption.htmlFor = `bank-destination-${index}`;
    select.dataset.index = index;
    select.dataset.blocked = blocked;
    select.add(new Option(blocked ? 'Account match needs review' : 'Skip this account', ''));
    if (existing) {
      select.add(new Option(`Keep in ${existing.name}`, `workspace:${existing.id}`));
      select.value = `workspace:${existing.id}`;
    } else if (!blocked) {
      for (const {id, name} of assignment.workspaces) select.add(new Option(name, `workspace:${id}`));
      select.add(new Option('Create an account', 'new'));
      select.value = useCurrent ? `workspace:${workspaceId}` : 'new';
      useCurrent = false;
    }
    select.addEventListener('change', updateButtons);
    row.append(caption, select);
    return row;
  });
  byId('bank-assignments').replaceChildren(...rows);
  show('', false, 'bank-assignment-status');
  updateButtons();
  byId('bank-assignment-dialog').showModal();
}

function openBankMenu(resume = true, preferPaypal = false) {
  byId('bank-setup').hidden = state.bankReady;
  byId('bank-choice').hidden = !state.bankReady;
  byId('bank-setup-guide').open = preferPaypal || !state.bank;
  show('', false, 'connect-status');
  const dialog = byId('connect-dialog');
  dialog.showModal();
  request('/api/gmail-history', undefined, '').then(({clientId, workspace}) => {
    byId('gmail-history-option').hidden = !clientId;
    if (clientId && !gmailImportFrame.hasAttribute('src')) {
      const url = gmailSetupUrl(state.bank ? workspaceId : workspace);
      url.searchParams.set('embedded', '1');
      gmailImportFrame.src = url.href;
    }
  }).catch(() => { byId('gmail-history-option').hidden = true; });
  if (state.bankReady) work('Loading supported providers…', async () => {
    show('', false, 'connect-status');
    if (resume) {
      const {assignment} = await request('/api/bank-assignments');
      if (assignment) {
        dialog.close();
        showBankAssignment(assignment);
        return;
      }
    }
    await loadBankOptions(preferPaypal);
  }, 'connect-status');
}

byId('open-connect').addEventListener('click', () => {
  if (state.selection) showAccountSelection();
  else openBankMenu();
});
byId('connect-paypal').addEventListener('click', () => openBankMenu(false, true));
byId('choose-other-bank').addEventListener('click', () => {
  byId('bank-assignment-dialog').close();
  openBankMenu(false);
});
byId('sign-out').addEventListener('click', () => work('Signing out…', async () => {
  const response = await fetch('/auth/logout', {method: 'POST'});
  if (!response.ok) throw new Error('BankExpenses could not finish signing out. Try again.');
  location.replace('/');
}));
byId('authorize').addEventListener('click', () => work('Opening bank approval…', async () => {
  const {url} = await request('/api/connect', {bank: byId('bank-name').value, bankFirst: true});
  window.location.assign(url);
}, 'connect-status'));
async function copyField(field, target, label) {
  const input = byId(field);
  try { await navigator.clipboard.writeText(input.value); show(`${label} copied.`, false, target); }
  catch { input.select(); show(`Copy the selected ${label.toLowerCase()}.`, false, target); }
}

function renderReceiptInbox(inbox) {
  byId('receipt-enable').hidden = !inbox.available || Boolean(inbox.address);
  byId('receipt-fields').hidden = !inbox.address;
  byId('receipt-address').value = inbox.address ?? '';
  byId('receipt-code').hidden = !inbox.gmailCode;
  byId('receipt-code').textContent = inbox.gmailCode ? `Gmail confirmation code ${inbox.gmailCode}` : '';
  show(!inbox.available ? 'Receipt forwarding is waiting for the app’s receiving address.' :
    inbox.lastReceipt ? `Last receipt recognized ${localTime.format(new Date(inbox.lastReceipt))}.` :
    inbox.address ? 'Waiting for purchase receipts.' : '', false, 'receipt-status');
}

async function checkReceipts() {
  show('Checking the receipt inbox…', false, 'receipt-status');
  try { renderReceiptInbox(await request('/api/receipt-inbox', undefined, '')); }
  catch (error) { show(error.message, true, 'receipt-status'); }
}

function gmailSetupUrl(id = workspaceId) {
  const url = new URL('/gmail-connect.html', location.origin);
  if (id) url.searchParams.set('workspace', id);
  if (chartView.month) url.searchParams.set('month', chartView.month);
  return url;
}

window.addEventListener('message', event => {
  if (event.origin !== location.origin || event.source !== gmailImportFrame.contentWindow || event.data?.type !== 'bankexpenses:gmail-import') return;
  if (event.data.complete === true) {
    const account = new URL(gmailImportFrame.src).searchParams.get('workspace') ?? '';
    const resume = new URL(workspaceLocation(account), location.origin);
    if (chartView.month) resume.searchParams.set('month', chartView.month);
    resume.searchParams.set('gmailSync', '1');
    location.replace(resume.href);
  } else if (Number.isSafeInteger(event.data.height) && event.data.height > 0 && event.data.height <= 1024) {
    gmailImportFrame.style.height = `${event.data.height}px`;
  } else if (typeof event.data.message === 'string') {
    show(event.data.message, event.data.error === true, 'gmail-import-status');
  }
});

byId('receipt-setup').addEventListener('toggle', event => {
  if (event.currentTarget.open) checkReceipts();
});
byId('receipt-check').addEventListener('click', checkReceipts);
byId('receipt-copy').addEventListener('click', () => copyField('receipt-address', 'receipt-status', 'Receipt address'));
for (const [id, enabled] of [['receipt-enable', true], ['receipt-disable', false]]) {
  byId(id).addEventListener('click', () => work('Updating the receipt address…', async () => {
    renderReceiptInbox(await request('/api/receipt-inbox', {enabled}, ''));
    if (!enabled) show('Receipt address disabled. Remove it from your email forwarding filter.', false, 'receipt-status');
  }, 'receipt-status'));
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
  show('', false, 'connect-status');
  await loadBankOptions();
}, 'connect-status'));
byId('bank-name').addEventListener('change', updateButtons);
byId('bank-account').addEventListener('change', updateButtons);
byId('confirm-bank-account').addEventListener('click', () => work('Saving this account…', async () => {
  const {extendedHistory} = await request('/api/bank-account', {
    index: Number(byId('bank-account').value), nonce: state.selection.nonce,
  });
  location.replace(workspaceLocation(workspaceId, extendedHistory ? 'history' : 'connected'));
}, 'bank-account-status'));
byId('save-bank-assignments').addEventListener('click', () => work('Saving account assignments…', async () => {
  const {assigned} = await request('/api/bank-assignments', {nonce: bankAssignment.nonce, assignments: selectedAssignments()});
  let failed = false;
  for (const [index, slot] of assigned.entries()) {
    show(`Importing ${slot.name} (${index + 1} of ${assigned.length})…`, false, 'bank-assignment-status');
    try { await request('/api/sync', {extendedHistory: slot.extendedHistory}, slot.id); }
    catch { failed = true; }
  }
  const destination = assigned.some(slot => slot.id === workspaceId) ? workspaceId : assigned[0].id;
  if (!failed) {
    const gmail = await request('/api/gmail-history', undefined, '').catch(() => null);
    if (gmail?.clientId && !gmail.state) {
      location.replace(gmailSetupUrl(destination).href);
      return;
    }
  }
  location.replace(workspaceLocation(destination, failed ? 'assigned-partial' : 'assigned'));
}, 'bank-assignment-status'));
byId('month').addEventListener('change', event => {
  navigateCharts({...chartView, month: event.currentTarget.value}, {source: 'pie'});
});
window.addEventListener('popstate', event => {
  if (event.state?.spending) navigateCharts(restoreChartView(event.state.spending), {restore: true});
});
byId('all-groups').addEventListener('click', () => drillUp('pie'));
donut.addEventListener('pointermove', event => {
  const slice = sliceAt(event);
  donut.style.cursor = slice ? 'pointer' : '';
  highlightSlice(slice?.name);
});
donut.addEventListener('pointerleave', () => highlightSlice());
donut.addEventListener('click', event => {
  const slice = sliceAt(event);
  if (slice) selectSegment(slice.name, 'pie');
});
for (const id of ['chart-legend', 'trend-legend', 'trend-columns']) {
  const element = byId(id);
  const nameOf = target => {
    const entry = target.closest('[data-name], [data-category]');
    return entry?.dataset.name ?? entry?.dataset.category;
  };
  element.addEventListener('pointerover', event => {
    const name = nameOf(event.target);
    if (name || id === 'trend-columns') highlightSlice(name);
  });
  element.addEventListener('pointerleave', () => highlightSlice());
  element.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible')) highlightSlice(nameOf(event.target));
  });
  element.addEventListener('focusout', event => {
    if (!element.contains(event.relatedTarget)) highlightSlice();
  });
}
byId('show-category-rows').addEventListener('click', () => { categoryLimit += pageSize; renderChart(); });
byId('show-investment-rows').addEventListener('click', () => { investmentLimit += pageSize; renderInvestments(); });
byId('trend-back').addEventListener('click', () => drillUp('trend'));
document.addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  if (busy || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target;
  if (!(target instanceof HTMLElement) || target.isContentEditable ||
      target.closest('select, textarea, input:not([type=checkbox])') || document.querySelector('dialog[open]')) return;
  const month = adjacentTrendMonth(event.key === 'ArrowLeft' ? -1 : 1);
  if (!month) return;
  event.preventDefault();
  const source = byId('trend-panel').contains(target) ? 'trend' : 'pie';
  selectTrendMonth(month, source);
});
byId('trend-average').addEventListener('click', () => {
  navigateCharts({...chartView, average: !chartView.average}, {source: 'trend'});
});
byId('trend-hide-excluded').addEventListener('change', event => {
  navigateCharts({...chartView, hideExcluded: event.currentTarget.checked}, {source: 'trend'});
});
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
function openReview(filter = 'all') {
  pressedReviewBackdrop = false;
  reviewLimit = pageSize;
  byId('review-filter').value = filter;
  show('', false, 'review-status');
  reviewDialog.showModal();
  renderReview();
}
reviewDialog.addEventListener('close', () => { paypalBreakdown = undefined; });
byId('open-review').addEventListener('click', () => openReview());
byId('open-paypal-review').addEventListener('click', () => openReview('paypal'));
byId('open-bizum-review').addEventListener('click', () => openReview('bizum'));
byId('review-filter').addEventListener('change', () => { reviewLimit = pageSize; renderReview(); });
byId('show-review-rows').addEventListener('click', () => { reviewLimit += pageSize; renderReview(); });
byId('refresh-history').addEventListener('click', () => work('Refreshing bank history…', async () => {
  const result = await request('/api/sync', {refreshHistory: true});
  await load();
  show(result.message, false, 'review-status');
}, 'review-status'));
byId('check-transfer-concepts').addEventListener('click', () => work('Checking bank concepts…', async () => {
  const months = [...state.months].sort();
  const totals = {checked: 0, available: 0, fromDetails: 0, detailReads: 0, noDetailId: 0,
    notMatched: 0, failures: 0};
  for (const [index, month] of months.entries()) {
    show(`Checking bank concepts • ${index + 1} of ${months.length} months…`, false, 'review-status');
    let offset = 0;
    do {
      const result = await request('/api/transfer-concepts', {month, revision: state.lastSync, offset});
      for (const key of Object.keys(totals)) totals[key] += result[key];
      if (result.available) invalidateReports(month);
      offset = result.nextOffset;
    } while (offset !== undefined);
  }
  await loadMonth();
  const details = [`${totals.available} concepts available for ${totals.checked} internal transfers and outgoing Bizums across ${months.length} months.`];
  if (totals.detailReads) details.push(`${totals.fromDetails} found in ${totals.detailReads} detail requests.`);
  if (totals.noDetailId) details.push(`${totals.noDetailId} transfers had no detail ID.`);
  if (totals.notMatched) details.push(`${totals.notMatched} transfers were missing from the bank’s current history.`);
  if (totals.failures) details.push(`The bank could not finish ${totals.failures} checks.`);
  show(details.join(' '), false, 'review-status');
}, 'review-status'));
byId('transfer-concept-form').addEventListener('submit', event => {
  event.preventDefault();
  work('Importing bank concepts…', async () => {
    const field = byId('transfer-concept-text');
    const rows = field.value.trim().split(/\r?\n/).filter(line => line.trim()).map(line => {
      const match = /^(\d{4}-\d{2}-\d{2})\t(-\d{1,8})[.,](\d{2})\t([^\t]+)$/.exec(line);
      if (!match) throw new Error('Use a date, a negative EUR amount and a concept separated by tabs.');
      const [, date, euros, centDigits, concept] = match;
      return {date, cents: -(Number(euros.slice(1)) * 100 + Number(centDigits)), concept: concept.trim()};
    });
    const months = Map.groupBy(rows, item => item.date.slice(0, 7));
    if ([...months.keys()].some(month => !state.months.includes(month)))
      throw new Error('Choose an account that has imported every month in the pasted list.');
    const totals = {imported: 0, alreadySaved: 0, noMatch: 0, conflict: 0};
    for (const [month, concepts] of months) {
      const result = await request('/api/transfer-concept-import', {month, revision: state.lastSync, concepts});
      for (const key of Object.keys(totals)) totals[key] += result[key];
      if (result.imported) invalidateReports(month);
    }
    await loadMonth();
    const messages = [`${totals.imported} concepts imported.`];
    if (totals.alreadySaved) messages.push(`${totals.alreadySaved} already saved.`);
    if (totals.noMatch) messages.push(`${totals.noMatch} had no matching internal transfer.`);
    if (totals.conflict) messages.push(`${totals.conflict} had multiple matches or a different saved concept.`);
    if (!totals.noMatch && !totals.conflict) field.value = '';
    show(messages.join(' '), false, 'review-status');
  }, 'review-status');
});

async function showPaypalSyncResults(targets) {
  const results = byId('paypal-sync-results');
  const month = chartView.month || lastTwelveMonths().at(-1);
  const banks = targets.filter(target => !isPaypalBank(target.bank));
  const wallets = targets.some(target => isPaypalBank(target.bank));
  const entries = [];
  for (const {id, name, bank} of banks) {
    const item = element('article');
    try {
      if (id === workspaceId && !report.transactions.some(row => row.paypal)) continue;
      const cached = id === workspaceId && paypalBreakdown?.month === month && paypalBreakdown.rows ? paypalBreakdown : null;
      const details = cached ?? await request(`/api/paypal-breakdown?${new URLSearchParams({month, summary: '1'})}`, undefined, id);
      if (!details.count) continue;
      const date = monthFormat.format(new Date(`${month}-01T00:00:00Z`));
      item.append(element('strong', `${name} (${bank}) · ${date}`));
      item.append(element('p', !details.source ? 'Connect PayPal to find the merchants behind these charges.' :
        !details.synced ? 'PayPal activity is waiting for its first successful sync.' : paypalMatchCounts(details)));
      const link = element('a', 'Review PayPal matches');
      const query = new URLSearchParams({paypal: month});
      if (id) query.set('workspace', id);
      link.href = `/?${query}`;
      item.append(link);
    } catch (error) {
      item.append(element('p', `Couldn’t refresh PayPal matches for ${name} (${bank}). ${error.message}`));
    }
    entries.push(item);
  }
  if (!entries.length && wallets)
    entries.push(element('p', banks.length ? 'No bank PayPal charges in this month.' : 'Connect a bank account to compare PayPal payments.'));
  keepChartPosition(undefined, () => {
    results.replaceChildren(...entries);
    results.hidden = !entries.length;
  });
}

async function syncFromBank({extendedHistory = false, includePaypal = false, resumeGmail = false} = {}) {
  const button = byId('sync');
  button.textContent = 'Syncing…';
  button.setAttribute('aria-busy', 'true');
  byId('paypal-sync-results').hidden = true;
  try {
    const {targets, gmailHistory} = includePaypal ? await request('/api/sync-targets') :
      {targets: [{id: workspaceId, bank: state.bank, extendedHistory}]};
    if (!targets.length) throw new Error('Connect an account before syncing.');
    if (!resumeGmail && gmailHistory?.status === 'available') {
      location.assign(gmailSetupUrl().href);
      return;
    }
    const notices = [];
    const month = chartView.month;
    let historyMessage;
    for (const {id, name, bank, extendedHistory} of targets) {
      if (targets.length > 1) button.textContent = `Syncing ${bank}…`;
      try {
        const options = extendedHistory ? {extendedHistory: true} : {};
        if (includePaypal && isPaypalBank(bank)) {
          options.paypalHistory = true;
          if (month) options.paypalMonth = month;
        }
        const result = await request('/api/sync', options, id);
        if (result.paypalHistoryLimited)
          notices.push(`Couldn’t refresh ${name} (${bank}) for the selected month. Saved transactions are still available.`);
        if (extendedHistory && id === workspaceId) historyMessage = result.message;
      } catch (error) {
        if (targets.length === 1) throw error;
        notices.push(`Couldn’t sync ${name} (${bank}). ${error.message}`);
      }
    }
    await load();
    if (includePaypal && (targets.some(target => isPaypalBank(target.bank)) ||
        report.transactions.some(row => row.paypal)))
      button.textContent = 'Refreshing PayPal matches…';
    await paypalBreakdown?.pending;
    if (includePaypal) await showPaypalSyncResults(targets);
    if (resumeGmail && gmailHistory?.status === 'complete') {
      notices.unshift(`${gmailHistory.matched} receipts found in Gmail.${gmailHistory.oversized ?
        ` ${gmailHistory.oversized} messages exceeded the size limit.` : ''}`);
      show(notices.join(' '), notices.length > 1 || gmailHistory.oversized > 0);
    } else if (notices.length) show(notices.join(' '), true);
    else if (historyMessage) show(historyMessage);
  } finally {
    button.textContent = 'Sync now';
    button.removeAttribute('aria-busy');
  }
}
byId('sync').addEventListener('click', () => work('', () => syncFromBank({includePaypal: true})));
byId('download').addEventListener('click', () => work('Preparing your Excel download…', async () => {
  byId('export-menu').hidePopover();
  const months = [];
  for (let index = 0; index < state.months.length; index += 4) {
    months.push(...await Promise.all(state.months.slice(index, index + 4).map(async month =>
      [month, await request(`/api/month?${new URLSearchParams({month, revision: state.lastSync})}`)])));
  }
  const blob = new Blob(await calculateWorkbook(months, state.lastSync), {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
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

const approvalErrors = new Map([
  ['retry', 'Approval could not be completed. Open Connect bank or wallet to try again.'],
  ['choose', 'Approval could not be completed. Open Connect bank or wallet to try again.'],
  ['link-account', 'Enable Banking returned no accounts. Use Link accounts in its Control Panel, then open Connect bank or wallet again.'],
  ['used-account', 'These accounts are already assigned. Link a new account in Enable Banking, then open Connect bank or wallet.'],
  ['wrong-account', 'Open Connect bank or wallet and approve the account already linked here.'],
  ['no-eligible-account', 'The provider returned no eligible personal euro accounts. Open Connect bank or wallet to try another account.'],
]);

work('', async () => {
  const query = new URLSearchParams(location.search);
  const approval = query.get('approval');
  const paypalMonth = query.get('paypal') ?? '';
  const resumeGmail = query.get('gmailSync') === '1';
  const requestedMonth = resumeGmail ? query.get('month') ?? '' : paypalMonth;
  if (resumeGmail) history.replaceState(history.state, '', workspaceLocation());
  const view = approval ? defaultView : /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)
    ? {...defaultView, month: requestedMonth}
    : restoreChartView(history.state?.spending);
  await load(view);
  saveChartView(true);
  if (!approval && paypalMonth === chartView.month && !byId('open-paypal-review').hidden) openReview('paypal');
  if (resumeGmail) {
    await syncFromBank({includePaypal: true, resumeGmail});
  } else if (approval === 'history') {
    await syncFromBank({extendedHistory: true, includePaypal: isPaypalBank(state.bank)});
  } else if (approval === 'assign-bank') {
    const {assignment} = await request('/api/bank-assignments');
    if (assignment) showBankAssignment(assignment);
    else show('This approval expired. Open Connect bank or wallet to approve again.', true);
  } else if (approval === 'assigned-partial') {
    show('Accounts saved. Switch to the account that failed to import and choose Sync now to retry.', true);
  } else if (approval === 'choose' && state.selection) showAccountSelection();
  else if (approval === 'connected') show('Bank approved. Select Sync now to fetch transactions.');
  else if (approvalErrors.has(approval)) show(approvalErrors.get(approval), true);
  else show('');
});
