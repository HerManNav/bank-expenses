import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';

const files = ['index.html', 'privacy.html', 'signin.html', 'signin.js', 'app.js', 'spending.js', 'merchant-catalog.js', 'service-catalog.js',
  'categories.js', 'insurance.js', 'transaction-text.js', 'merchant-directory.js', 'spending-view.js', 'report-client.js', 'report-worker.js',
  'chart.js', 'chart-palette.js', 'trend.js', 'excel.js', 'excel-template.js', 'receipt-content.js', 'insurance-receipt.js', 'insurance-pdf.js',
  'gmail-connect.html', 'gmail-connect.js', 'gmail-history.js', 'google-link.html', 'styles.css'];
const types = {html: 'text/html', js: 'text/javascript', css: 'text/css'};
const resources = await Promise.all(files.map(async file => [
  file === 'index.html' ? '/' : `/${file}`,
  [types[file.split('.').at(-1)], await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8')],
]));
const mimeDirectory = new URL('.', import.meta.resolve('postal-mime'));
const mimeModules = (await readdir(mimeDirectory)).filter(file => file.endsWith('.js')).sort();
resources.push(...await Promise.all(mimeModules.map(async file => [
  `/mail-parser/${file}`, [types.js, await readFile(new URL(file, mimeDirectory), 'utf8')],
])));
await writeFile(new URL('../worker/assets.generated.js', import.meta.url),
  `export const assets = new Map(${JSON.stringify(resources)});\n`);

const pdfAssets = new URL('../public/static/pdfjs/', import.meta.url);
const pdfPackage = new URL('../', import.meta.resolve('pdfjs-dist'));
await mkdir(pdfAssets, {recursive: true});
await Promise.all(['build/pdf.min.mjs', 'build/pdf.worker.min.mjs', 'LICENSE'].map(file =>
  copyFile(new URL(file, pdfPackage), new URL(file.split('/').at(-1), pdfAssets))));
