import { sheets } from './excel-template.js';
import { reviewCategory, summarize } from './spending.js';

const utf8 = new TextEncoder();
const dateBase = Date.parse('1899-12-30T00:00:00Z');
const columns = 'BCDEFGH';
const serialDate = value => (Date.parse(`${value}T00:00:00Z`) - dateBase) / 86_400_000;
const xml = value => value.toWellFormed().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
  .replace(/_x[\da-fA-F]{4}_/g, match => `_x005F_${match.slice(1)}`).replace(/[&<>]/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'}[char]));

function cell(reference, style, value) {
  if (typeof value === 'string') return `<x:c r="${reference}" s="${style}" t="inlineStr"><x:is><x:t xml:space="preserve">${xml(value)}</x:t></x:is></x:c>`;
  if (!Number.isFinite(value)) throw new Error('An invalid number was found in the workbook data.');
  return `<x:c r="${reference}" s="${style}" t="n"><x:v>${value}</x:v></x:c>`;
}

function fill(template, records, styles, extraColumns, synced) {
  if (records.length > 1_048_568) throw new Error('The worksheet exceeds Excel’s row limit.');
  const rows = records.map((record, index) => {
    const row = index + 9;
    return `<x:row r="${row}" ht="14" customHeight="1">${record.map((value, i) => cell(`${columns[i]}${row}`, styles[i], value)).join('')}</x:row>`;
  }).join('');
  let result = template.replace(/<x:row r="9">.*?<\/x:row>/s, () => rows);
  const firstExtra = styles.length - extraColumns.length;
  const headers = extraColumns.map(([name], index) => cell(`${columns[firstExtra + index]}8`, 9, name)).join('');
  const widths = extraColumns.map(([, width], index) => {
    const position = firstExtra + index + 2;
    return `<x:col min="${position}" max="${position}" width="${width}" customWidth="1"/>`;
  }).join('');
  result = result.replace(/(<x:row r="8"[^>]*>.*?)<\/x:row>/s, (_match, header) => `${header}${headers}</x:row>`)
    .replace('</x:cols>', `${widths}</x:cols>`);
  if (records.length) result = result.replace('</x:sheetData>', `</x:sheetData><x:autoFilter ref="B8:${columns[styles.length - 1]}${8 + records.length}"/>`);
  if (synced) result = result.replace('<x:c r="C5" s="2"/>', () => cell('C5', 2, synced));
  return result;
}

const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

// Store ZIP entries without compression. The Excel work happens in the browser.
function zip(parts) {
  const local = [];
  const central = [];
  let offset = 0;
  let directorySize = 0;
  for (const [name, content] of Object.entries(parts)) {
    const filename = utf8.encode(name);
    const data = utf8.encode(content);
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(12, 33, true);
    head.setUint32(14, crc, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, data.length, true);
    head.setUint16(26, filename.length, true);
    local.push(head.buffer, filename, data);

    const record = new DataView(new ArrayBuffer(46));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    record.setUint16(6, 20, true);
    record.setUint16(14, 33, true);
    record.setUint32(16, crc, true);
    record.setUint32(20, data.length, true);
    record.setUint32(24, data.length, true);
    record.setUint16(28, filename.length, true);
    record.setUint32(42, offset, true);
    central.push(record.buffer, filename);
    offset += 30 + filename.length + data.length;
    directorySize += 46 + filename.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, central.length / 2, true);
  end.setUint16(10, central.length / 2, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return [...local, ...central, end.buffer];
}

export function workbook(months, synced) {
  const summary = [];
  const detail = [];
  for (const [month, records] of months) {
    const {groups, transactions, reviewTotal} = summarize(records);
    const monthDate = serialDate(`${month}-01`);
    if (reviewTotal) summary.push([monthDate, reviewCategory, reviewTotal / 100, reviewCategory]);
    for (const group of groups)
      for (const category of group.categories) summary.push([monthDate, category.name, category.cents / 100, group.name]);
    transactions.sort((a, b) => b.date.localeCompare(a.date));
    for (const {date, party, description, transferConcept, category, cents, group, tags} of transactions)
      detail.push([serialDate(date), party, [description, transferConcept].filter(Boolean).join(' | '),
        category, cents / 100, group, tags.join(', ')]);
  }
  const parts = {...sheets};
  const first = 'xl/worksheets/sheet1.xml';
  const second = 'xl/worksheets/sheet2.xml';
  parts[first] = fill(parts[first], summary, [12, 2, 13, 2], [['Group', 26]], synced?.replace('T', ' ').replace(/(?:\.\d+)?Z$/, ''));
  parts[second] = fill(parts[second], detail, [14, 2, 2, 2, 15, 2, 2], [['Group', 26], ['Tags', 30]]);
  return zip(parts);
}
