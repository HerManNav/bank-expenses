import { maxInsurancePdfBytes } from './insurance-receipt.js';

const maxPages = 12;
const maxText = 100_000;

export async function insurancePdfText(loadingTask) {
  const document = await loadingTask.promise;
  if (document.numPages > maxPages) return null;
  const lines = [];
  let length = 0;
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const content = await page.getTextContent();
    let vertical;
    let line = [];
    for (const item of content.items) {
      if (typeof item.str !== 'string') continue;
      length += item.str.length + 1;
      if (length > maxText) return null;
      if (vertical !== undefined && Math.abs(vertical - item.transform[5]) > 2 && line.length) {
        lines.push(line.join(' '));
        line = [];
      }
      vertical = item.transform[5];
      if (item.str.trim()) line.push(item.str.trim());
      if (item.hasEOL && line.length) {
        lines.push(line.join(' '));
        line = [];
      }
    }
    if (line.length) lines.push(line.join(' '));
    page.cleanup();
  }
  return lines.join('\n');
}

export async function readInsurancePdf(bytes) {
  if (!bytes.length || bytes.length > maxInsurancePdfBytes || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') return null;
  const { getDocument, PDFWorker } = await import('/pdfjs/pdf.min.mjs');
  const port = new Worker('/pdfjs/pdf.worker.min.mjs', {type: 'module'});
  let worker, task, timer;
  try {
    worker = PDFWorker.create({port});
    task = getDocument({data: bytes, worker, stopAtErrors: true, useWasm: false, useWorkerFetch: false, disableFontFace: true,
      isOffscreenCanvasSupported: false, isImageDecoderSupported: false, useSystemFonts: false});
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The insurance PDF took too long to read.')), 5000);
    });
    return await Promise.race([insurancePdfText(task), timeout]);
  } finally {
    clearTimeout(timer);
    void task?.destroy().catch(() => {});
    worker?.destroy();
    port.terminate();
  }
}
