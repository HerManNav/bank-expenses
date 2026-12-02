import { chartColor } from './chart-palette.js';

const madridMonth = new Intl.DateTimeFormat('en', {timeZone: 'Europe/Madrid', year: 'numeric', month: 'numeric'});
const shortMonth = new Intl.DateTimeFormat(undefined, {month: 'short', timeZone: 'UTC'});
const fullMonth = new Intl.DateTimeFormat(undefined, {month: 'long', year: 'numeric', timeZone: 'UTC'});
const euros = new Intl.NumberFormat(undefined, {style: 'currency', currency: 'EUR'});
const ticks = new Intl.NumberFormat(undefined, {style: 'currency', currency: 'EUR', maximumFractionDigits: 0});
const amount = cents => euros.format(cents / 100);
const monthDate = month => new Date(`${month}-01T00:00:00Z`);

export function lastTwelveMonths(now = new Date()) {
  const parts = madridMonth.formatToParts(now);
  const year = Number(parts.find(part => part.type === 'year').value);
  const month = Number(parts.find(part => part.type === 'month').value);
  return Array.from({length: 12}, (_, index) => new Date(Date.UTC(year, month - 12 + index, 1)).toISOString().slice(0, 7));
}

export function summarizeTrend(months, reports, groupName, categoryName) {
  const groupTotals = new Map();
  const points = months.map(month => {
    const report = reports.get(month);
    if (!report) return {month, groups: null, cash: 0};
    const categories = report.groups.find(group => group.name === groupName)?.categories ?? [];
    const groups = groupName ? categories.filter(category => !categoryName || category.name === categoryName) : report.groups;
    for (const {name, cents} of groups) groupTotals.set(name, (groupTotals.get(name) ?? 0) + cents);
    return {month, groups, cash: groups.reduce((sum, group) => sum + group.cents, 0),
      reviewTotal: groupName ? 0 : report.reviewTotal};
  });
  const legend = [...groupTotals].sort(([nameA, centsA], [nameB, centsB]) => centsB - centsA || nameA.localeCompare(nameB))
    .map(([name]) => name);
  const imported = points.filter(point => point.groups !== null);
  const average = imported.length ? imported.reduce((sum, point) => sum + point.cash, 0) / imported.length : null;
  return {points, legend, average, monthCount: imported.length};
}

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

export function trendScale(maximum) {
  if (maximum <= 300) return {step: 100, intervals: 3, upper: 300};
  const power = 10 ** Math.floor(Math.log10(Math.max(100, maximum / 5)));
  const candidates = [1, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10].map(value => {
    const step = Math.round(value * power / 100) * 100;
    const intervals = Math.ceil(maximum / step);
    return {step, intervals, upper: step * intervals};
  });
  return candidates.filter(({intervals}) => intervals >= 3 && intervals <= 6)
    .sort((a, b) => a.upper - b.upper || Math.abs(a.intervals - 4) - Math.abs(b.intervals - 4))[0];
}

export function highlightTrendMonth(columns, selectedMonth) {
  for (const button of columns.querySelectorAll('button[data-month]')) {
    const selected = !button.disabled && button.dataset.month === selectedMonth;
    button.setAttribute('aria-pressed', String(selected));
    button.parentElement.classList.toggle('selected', selected);
  }
}

export function renderTrend(view, summary, {onMonth, onDrill, selectedMonth, subgroup, showAverage}) {
  const {points, legend, average, monthCount} = summary;
  const {period, columns, scale, legendNode, scroller, details, averageNote} = view;
  const firstRender = columns.childElementCount === 0;
  const scrollLeft = scroller.scrollLeft;
  const start = fullMonth.format(monthDate(points[0].month));
  const end = fullMonth.format(monthDate(points.at(-1).month));
  period.textContent = `${start} to ${end}`;
  const {step, intervals, upper} = trendScale(Math.max(...points.map(point => point.cash)));
  columns.style.setProperty('--trend-grid-step', `${100 / intervals}%`);
  scale.replaceChildren(...Array.from({length: intervals + 1}, (_, index) =>
    node('span', '', ticks.format((intervals - index) * step / 100))));
  legendNode.replaceChildren(...legend.map(name => {
    const item = node('li');
    const entry = onDrill ? node('button', 'trend-key') : node('span', 'trend-key');
    if (onDrill) {
      entry.type = 'button';
      entry.addEventListener('click', () => onDrill(name));
    }
    const swatch = node('span', 'chart-swatch');
    swatch.style.backgroundColor = chartColor(name, subgroup);
    entry.append(swatch, node('span', '', name));
    item.append(entry);
    return item;
  }));
  const describe = ({month, cash, groups, reviewTotal}) => {
    const label = fullMonth.format(monthDate(month));
    const pending = reviewTotal ? ` · ${amount(reviewTotal)} needs review` : '';
    details.textContent = groups ? `${label} · ${amount(cash)} categorized${pending}` : `${label} · no imported data`;
  };
  columns.replaceChildren(...points.map(point => {
    const {month, cash, groups, reviewTotal} = point;
    const monthName = fullMonth.format(monthDate(month));
    const column = node('div', 'trend-column');
    const monthButton = node('button', 'trend-month', shortMonth.format(monthDate(month)));
    monthButton.type = 'button';
    monthButton.dataset.month = month;
    const breakdown = groups?.map(({name, cents}) => `${name} ${amount(cents)}`).join(', ');
    const pending = reviewTotal ? `${amount(reviewTotal)} needs review` : '';
    const label = groups ? [monthName, `${amount(cash)} categorized`, breakdown, pending].filter(Boolean).join(' · ')
      : `${monthName} · no imported data`;
    monthButton.setAttribute('aria-label', label);
    monthButton.title = label;
    monthButton.disabled = !groups;
    const plot = node('div', 'trend-plot');
    const stack = node('div', groups ? 'trend-stack' : 'trend-stack missing');
    if (groups) {
      stack.style.height = cash ? `${100 * cash / upper}%` : '2px';
      for (const name of legend) {
        const group = groups.find(item => item.name === name);
        if (!group || !cash) continue;
        const segment = node(onDrill ? 'button' : 'span', 'trend-segment');
        const description = `${monthName} · ${name} · ${amount(group.cents)}`;
        segment.title = description;
        if (onDrill) {
          segment.type = 'button';
          segment.tabIndex = -1;
          segment.setAttribute('aria-label', description);
          segment.dataset.category = name;
          segment.addEventListener('click', event => { event.stopPropagation(); onDrill(name); });
        }
        segment.style.flexBasis = `${100 * group.cents / cash}%`;
        segment.style.setProperty('--segment-color', chartColor(name, subgroup));
        stack.append(segment);
      }
    }
    plot.append(stack);
    column.append(plot, monthButton);
    column.addEventListener('mouseenter', () => describe(point));
    column.addEventListener('focusin', () => describe(point));
    if (groups) column.addEventListener('click', () => onMonth(month));
    return column;
  }));
  if (showAverage && average !== null) {
    const line = node('div', 'trend-average-line');
    line.style.top = `calc(var(--trend-height) * ${1 - average / upper})`;
    line.setAttribute('aria-hidden', 'true');
    columns.append(line);
  }
  averageNote.textContent = showAverage ? (average === null ? 'Monthly average unavailable'
    : `Monthly average ${amount(average)} across ${monthCount} imported ${monthCount === 1 ? 'month' : 'months'}`) : '';
  highlightTrendMonth(columns, selectedMonth);
  const latest = points.find(point => point.month === selectedMonth && point.groups) ?? points.findLast(point => point.groups);
  if (latest) describe(latest);
  else details.textContent = 'No imported data for these months.';
  scroller.scrollLeft = firstRender ? scroller.scrollWidth : scrollLeft;
}
