import { readFile, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { build } from 'esbuild';

const files = ['index.html', 'privacy.html', 'signin.html', 'signin.js', 'app.js', 'spending.js', 'merchant-catalog.js',
  'categories.js', 'transaction-text.js', 'merchant-directory.js', 'merchant-directory-data.js',
  'chart.js', 'trend.js', 'excel.js', 'excel-template.js', 'styles.css', 'connector-return.html', 'connector-return.js'];
const types = {html: 'text/html', js: 'text/javascript', css: 'text/css'};
const resources = await Promise.all(files.map(async file => [
  file === 'index.html' ? '/' : `/${file}`,
  [types[file.split('.').at(-1)], await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8')],
]));
const connector = await build({entryPoints: ['tools/bank-connector.mjs'],
  bundle: true, format: 'esm', platform: 'node', target: 'node24', write: false,
  plugins: [{name: 'connector-source', setup(compiler) {
    compiler.onResolve({filter: /.*/}, ({path, importer}) => {
      if (path.startsWith('node:')) return {path, external: true};
      const source = posix.join(posix.dirname(importer), path);
      if (!/^(?:tools|worker|public)\/[a-z0-9-]+\.m?js$/.test(source))
        return {errors: [{text: `Unexpected connector module ${path}`}]};
      return {path: source, namespace: 'connector-source'};
    });
    compiler.onLoad({filter: /.*/, namespace: 'connector-source'}, async ({path}) =>
      ({contents: await readFile(new URL(`../${path}`, import.meta.url), 'utf8'), loader: 'js'}));
  }}],
});
resources.push(['/bank-connector.mjs', ['text/javascript', connector.outputFiles[0].text]]);
await writeFile(new URL('../worker/assets.generated.js', import.meta.url),
  `export const assets = new Map(${JSON.stringify(resources)});\n`);
