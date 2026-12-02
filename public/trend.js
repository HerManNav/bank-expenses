import { groupColor } from './chart.js';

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

export function summarizeTrend(months, reports) {
  const groupTotals = new Map();
  const points = months.map(month => {
    const report = reports.get(month);
    if (!report) return {month, groups: null, cash: 0};
    const groups = report.groups;
    for (const {name, cents} of groups) groupTotals.set(name, (groupTotals.get(name) ?? 0) + cents);
    return {month, groups, cash: report.categorizedTotal, reviewTotal: report.reviewTotal};
  });
  const legend = [...groupTotals].sort(([nameA, centsA], [nameB, centsB]) => centsB - centsA || nameA.localeCompare(nameB))
    .map(([name]) => name);
  return {points, legend};
}

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function scaleStep(maximum) {
  const target = Math.max(100, maximum / 4);
  const power = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 2.5, 5, 10].find(value => value * power >= target) * power;
}

export function highlightTrendMonth(columns, selectedMonth) {
  for (const column of columns.querySelectorAll('button[data-month]'))
    column.setAttribute('aria-pressed', String(!column.disabled && column.dataset.month === selectedMonth));
}

export function renderTrend(view, {points, legend}, onMonth, selectedMonth) {
  const {period, columns, scale, legendNode, scroller, details} = view;
  const firstRender = columns.childElementCount === 0;
  const scrollLeft = scroller.scrollLeft;
  const start = fullMonth.format(monthDate(points[0].month));
  const end = fullMonth.format(monthDate(points.at(-1).month));
  period.textContent = `${start} to ${end}`;
  const step = scaleStep(Math.max(...points.map(point => point.cash)));
  const upper = 4 * step;
  scale.replaceChildren(...Array.from({length: 5}, (_, index) => node('span', '', ticks.format((4 - index) * step / 100))));
  legendNode.replaceChildren(...legend.map(name => {
    const item = node('li');
    const swatch = node('span', 'chart-swatch');
    swatch.style.backgroundColor = groupColor(name);
    item.append(swatch, node('span', '', name));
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
    const column = node('button', 'trend-column');
    column.type = 'button';
    column.dataset.month = month;
    const breakdown = groups?.map(({name, cents}) => `${name} ${amount(cents)}`).join(', ');
    const pending = reviewTotal ? `${amount(reviewTotal)} needs review` : '';
    const label = groups ? [monthName, `${amount(cash)} categorized`, breakdown, pending].filter(Boolean).join(' · ')
      : `${monthName} · no imported data`;
    column.setAttribute('aria-label', label);
    column.title = label;
    column.disabled = !groups;
    const plot = node('span', 'trend-plot');
    plot.setAttribute('aria-hidden', 'true');
    const stack = node('span', groups ? 'trend-stack' : 'trend-stack missing');
    if (groups) {
      stack.style.height = cash ? `${100 * cash / upper}%` : '2px';
      for (const name of legend) {
        const group = groups.find(item => item.name === name);
        if (!group || !cash) continue;
        const segment = node('span', 'trend-segment');
        segment.style.flexBasis = `${100 * group.cents / cash}%`;
        segment.style.backgroundColor = groupColor(name);
        stack.append(segment);
      }
    }
    plot.append(stack);
    column.append(plot, node('span', 'trend-month', shortMonth.format(monthDate(month))));
    column.addEventListener('mouseenter', () => describe(point));
    column.addEventListener('focus', () => describe(point));
    if (groups) column.addEventListener('click', () => onMonth(month));
    return column;
  }));
  highlightTrendMonth(columns, selectedMonth);
  const latest = points.find(point => point.month === selectedMonth && point.groups) ?? points.findLast(point => point.groups);
  if (latest) describe(latest);
  else details.textContent = 'No imported data for these months.';
  scroller.scrollLeft = firstRender ? scroller.scrollWidth : scrollLeft;
}
