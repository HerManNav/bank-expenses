import { emptyReport } from './spending-view.js';

let worker;
let nextId = 0;
const pending = new Map();

function reportWorker() {
  if (worker) return worker;
  const instance = new Worker(new URL('./report-worker.js', import.meta.url), {type: 'module'});
  instance.addEventListener('message', ({data: {id, result, error}}) => {
    if (worker !== instance) return;
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (error) request.reject(new Error(error));
    else request.resolve(result);
  });
  const failed = () => {
    if (worker !== instance) return;
    instance.terminate();
    worker = undefined;
    for (const {reject} of pending.values()) reject(new Error('Could not load the merchant catalog. Try again.'));
    pending.clear();
  };
  instance.addEventListener('error', failed);
  instance.addEventListener('messageerror', failed);
  worker = instance;
  return worker;
}

function request(operation, payload) {
  return new Promise((resolve, reject) => {
    const instance = reportWorker();
    const id = ++nextId;
    pending.set(id, {resolve, reject});
    try { instance.postMessage({id, operation, ...payload}); }
    catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

export const calculateReport = records => records.length ? request('report', {records}) : Promise.resolve(emptyReport());
export const calculateWorkbook = (months, synced) => request('workbook', {months, synced});
