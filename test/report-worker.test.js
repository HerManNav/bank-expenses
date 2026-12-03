import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { Worker } from 'node:worker_threads';

test('the browser report worker categorizes the large catalog and transfers an Excel workbook', async t => {
  const bootstrap = `import {parentPort, workerData} from 'node:worker_threads';
    globalThis.self = {
      addEventListener: (_, listener) => parentPort.on('message', data => listener({data})),
      postMessage: (data, transfers) => parentPort.postMessage(data, transfers),
    };
    await import(workerData);`;
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(bootstrap)}`), {
    workerData: new URL('../public/report-worker.js', import.meta.url).href,
  });
  t.after(() => worker.terminate());
  const records = [['2026-03-19', -675, 'OP 124 UGARIT CONTACTLESS', ''],
    ['2026-03-20', -999, 'FERRETERIA MENAJE ANWAL', '']];
  const report = once(worker, 'message');
  worker.postMessage({id: 1, operation: 'report', records});
  const [{id, result}] = await report;
  assert.equal(id, 1);
  assert.equal(result.total, 1674);
  assert.deepEqual(result.transactions.map(row => row.category), ['Bars & cafés', 'Home & DIY']);
  const workbook = once(worker, 'message');
  worker.postMessage({id: 2, operation: 'workbook', months: [['2026-03', records]]});
  const [file] = await workbook;
  assert.equal(file.id, 2);
  assert.equal(new DataView(file.result[0]).getUint32(0, true), 0x04034b50);
});
