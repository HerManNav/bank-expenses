import { summarize } from './spending.js';

self.addEventListener('message', async ({data: {id, operation, records, months, synced}}) => {
  try {
    if (operation === 'report') {
      self.postMessage({id, result: summarize(records)});
    } else if (operation === 'workbook') {
      const { workbook } = await import('./excel.js');
      const result = workbook(months, synced);
      const buffers = [...new Set(result.map(part => ArrayBuffer.isView(part) ? part.buffer : part))];
      self.postMessage({id, result}, buffers);
    } else {
      throw new Error('Unsupported report operation.');
    }
  } catch (error) {
    self.postMessage({id, error: error.message || 'Could not prepare the spending report.'});
  }
});
