import { readFile, writeFile } from 'node:fs/promises';

const files = ['index.html', 'privacy.html', 'signin.html', 'signin.js', 'app.js', 'spending.js', 'merchant-catalog.js', 'service-catalog.js',
  'categories.js', 'transaction-text.js', 'merchant-directory.js', 'merchant-directory-data.js',
  'chart.js', 'chart-palette.js', 'trend.js', 'excel.js', 'excel-template.js', 'styles.css'];
const types = {html: 'text/html', js: 'text/javascript', css: 'text/css'};
const resources = await Promise.all(files.map(async file => [
  file === 'index.html' ? '/' : `/${file}`,
  [types[file.split('.').at(-1)], await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8')],
]));
await writeFile(new URL('../worker/assets.generated.js', import.meta.url),
  `export const assets = new Map(${JSON.stringify(resources)});\n`);
