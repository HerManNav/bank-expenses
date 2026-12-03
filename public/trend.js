import { chartColor } from './chart-palette.js';
import { spendingSegments } from './spending-view.js';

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

export function summarizeTrend(months, reports, filter = {}, now = new Date()) {
  const totals = new Map();
  const points = months.map(month => {
    const report = reports.get(month);
    if (!report) return {month, groups: null, cash: 0};
    const groups = spendingSegments(report, filter);
    for (const {name, cents, excludedCents} of groups) {
      const total = totals.get(name) ?? {cents: 0, excludedCents: 0};
      totals.set(name, {cents: total.cents + cents, excludedCents: total.excludedCents + excludedCents});
    }
    return {month, groups, cash: groups.reduce((sum, group) => sum + group.cents, 0),
      reviewTotal: filter.group ? 0 : report.reviewTotal};
  });
  const combined = entry => entry.cents + entry.excludedCents;
  const legend = [...totals].sort(([nameA, a], [nameB, b]) => combined(b) - combined(a) || nameA.localeCompare(nameB))
    .map(([name]) => name);
  const currentMonth = lastTwelveMonths(now).at(-1);
  const imported = points.filter(point => point.month < currentMonth && point.groups !== null);
  const average = imported.length ? imported.reduce((sum, point) => sum + point.cash, 0) / imported.length : null;
  return {points, legend, totals, average, monthCount: imported.length};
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

export function renderTrend(view, summary, {onMonth, onDrill, onToggle, selectedMonth, subgroup, showAverage, hideExcluded}) {
  const {points, legend, totals, average, monthCount} = summary;
  const {period, columns, scale, legendNode, scroller, details, averageNote} = view;
  const firstRender = columns.childElementCount === 0;
  const previousMonth = columns.querySelector('.selected .trend-month')?.dataset.month;
  const scrollLeft = scroller.scrollLeft;
  const start = fullMonth.format(monthDate(points[0].month));
  const end = fullMonth.format(monthDate(points.at(-1).month));
  period.textContent = `${start} to ${end}`;
  const displayedCents = ({groups, cash}) => hideExcluded ? cash :
    cash + (groups?.reduce((sum, item) => sum + item.excludedCents, 0) ?? 0);
  const segmentModes = hideExcluded ? [false] : [false, true];
  const {step, intervals, upper} = trendScale(Math.max(...points.map(displayedCents)));
  columns.style.setProperty('--trend-grid-step', `${100 / intervals}%`);
  scale.replaceChildren(...Array.from({length: intervals + 1}, (_, index) =>
    node('span', '', ticks.format((intervals - index) * step / 100))));
  legendNode.replaceChildren(...legend.map(name => {
    const item = node('li');
    const total = totals.get(name);
    const included = total.cents > 0;
    item.className = 'trend-key';
    item.dataset.name = name;
    item.classList.toggle('muted', !included);
    const toggle = node('button', 'trend-toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-label', `Count ${name} in totals`);
    toggle.setAttribute('aria-pressed', total.excludedCents && included ? 'mixed' : String(included));
    toggle.title = `${included ? 'Exclude' : 'Include'} ${name}`;
    toggle.addEventListener('click', () => onToggle(name, !included));
    const swatch = node('span', 'chart-swatch');
    swatch.style.backgroundColor = chartColor(name, subgroup);
    toggle.append(swatch, name);
    item.append(toggle);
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
    const breakdown = groups?.filter(item => item.cents).map(({name, cents}) => `${name} ${amount(cents)}`).join(', ');
    const pending = reviewTotal ? `${amount(reviewTotal)} needs review` : '';
    const label = groups ? [monthName, `${amount(cash)} categorized`, breakdown, pending].filter(Boolean).join(' · ')
      : `${monthName} · no imported data`;
    monthButton.setAttribute('aria-label', label);
    monthButton.title = label;
    monthButton.disabled = !groups;
    const plot = node('div', 'trend-plot');
    const stack = node('div', groups ? 'trend-stack' : 'trend-stack missing');
    if (groups) {
      const displayed = displayedCents(point);
      stack.style.height = displayed ? `${100 * displayed / upper}%` : '2px';
      for (const muted of segmentModes) {
        for (const name of legend) {
          const group = groups.find(item => item.name === name);
          const cents = muted ? group?.excludedCents : group?.cents;
          if (!cents) continue;
          const segment = node(onDrill ? 'button' : 'span', muted ? 'trend-segment muted' : 'trend-segment');
          const description = `${monthName} · ${name} · ${amount(cents)}${muted ? ' excluded' : ''}`;
          segment.title = onDrill ? `${description} · Show ${name}` : description;
          segment.dataset.category = name;
          if (onDrill) {
            segment.type = 'button';
            segment.setAttribute('aria-label', `Show ${name} · ${monthName} · ${amount(cents)}${muted ? ' excluded' : ''}`);
            segment.addEventListener('click', event => { event.stopPropagation(); onDrill(name); });
          }
          segment.style.flexBasis = `${100 * cents / displayed}%`;
          segment.style.setProperty('--segment-color', chartColor(name, subgroup));
          stack.append(segment);
        }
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
  if (showAverage && average !== null) {
    averageNote.replaceChildren('Monthly average ', node('strong', '', amount(average)),
      ` across ${monthCount} completed ${monthCount === 1 ? 'month' : 'months'}`);
  } else {
    averageNote.textContent = showAverage ? 'Monthly average unavailable' : '';
  }
  if (showAverage) averageNote.append(node('small', 'trend-average-footnote',
    'The current month is excluded from the average. Only completed months with imported data count.'));
  highlightTrendMonth(columns, selectedMonth);
  const latest = points.find(point => point.month === selectedMonth && point.groups) ?? points.findLast(point => point.groups);
  if (latest) describe(latest);
  else details.textContent = 'No imported data for these months.';
  scroller.scrollLeft = firstRender ? scroller.scrollWidth : scrollLeft;
  const selection = columns.querySelector('.trend-column.selected');
  if (selection && selectedMonth !== previousMonth) {
    const frame = scroller.getBoundingClientRect();
    const {left, right} = selection.getBoundingClientRect();
    if (left < frame.left) scroller.scrollLeft += left - frame.left;
    else if (right > frame.right) scroller.scrollLeft += right - frame.right;
  }
}
