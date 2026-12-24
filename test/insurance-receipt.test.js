import assert from 'node:assert/strict';
import test from 'node:test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { importGmailHistory } from '../public/gmail-history.js';
import { insurancePdfText } from '../public/insurance-pdf.js';
import { insuranceMailReceipt, importedInsuranceReceipt, maxInsurancePdfBytes } from '../public/insurance-receipt.js';
import { insuranceReceiptCandidates } from '../worker/receipt-matches.js';

const now = Date.parse('2026-10-03T11:00:00Z');
const notice = {subject: 'Documentación de tu póliza Nº POLICY9182734', date: '2026-09-23',
  text: 'Documentación relativa a la póliza de tu vehículo de pruebas.\nPrivacidad y condiciones de uso.'};

test('insurance receipt parses localized terms, installment amounts, and due dates', async () => {
  const examples = [
    [notice, 'Línea Directa', ['Prima de su seguro es de 394,00 €\nPrimer Recibo: 197,00 €\nTotal anual: 394,00 €'],
      'Vehicle insurance', 19700, '2026-09-23', true],
    [{subject: 'Rebut de renovació', date: '2026-09-22', text: 'Tipus d’assegurança: llar\nImport total: 1.230,45 €\nData de cobrament: 2 d’octubre de 2026'},
      'FIATC', [], 'Home insurance', 123045, '2026-10-02', false],
    [{subject: 'Policy renewal', date: '2026-09-29', text: 'Insurance type: pet\nAmount paid: EUR 75.80\nPayment date: 2026-10-01'},
      'MAPFRE', [], 'Pet insurance', 7580, '2026-10-01', false],
    [{subject: 'Recibo de la póliza', date: '2026-09-30', text: 'Póliza de\nvida\nTOTAL A PAGAR\n232,06 EUR'},
      'Zurich', [], 'Life insurance', 23206, '2026-09-30', true],
    [{subject: 'Recibo de renovación', date: '2026-09-30', text: 'Póliza de salud\nLa prima de su seguro es de 132,19 €, que cobraremos próximamente.'},
      'DKV', [], 'Health & dental insurance', 13219, '2026-09-30', true],
  ];
  for (const [mail, issuer, attachments, category, cents, date, estimatedDate] of examples) {
    const receipt = await insuranceMailReceipt(mail, issuer, 'message-123', attachments, now);
    assert.ok(receipt, mail.text);
    assert.match(receipt.reference, /^INS-[a-f\d]{64}$/);
    assert.deepEqual(receipt, {source: 'Insurance', merchant: issuer, reference: receipt.reference, item: category, cents, date, estimatedDate});
    assert.deepEqual(importedInsuranceReceipt({...receipt, rawEmail: mail.text}, now), receipt);
  }
});

test('insurance receipt leaves policy conflicts, quotes, and payment changes unclassified', async () => {
  for (const [mail, attachments] of [
    [{...notice, subject: 'Confirmación forma de pago de la póliza'}, ['Primer recibo: 197,00 €']],
    [{...notice, subject: 'Presupuesto póliza'}, ['Total a pagar: 197,00 €']],
    [notice, ['Seguro de hogar\nPrimer recibo: 197,00 €']],
    [notice, ['Seguro de vehículo y hogar\nPrimer recibo: 197,00 €']],
    [notice, ['Póliza número AMB2345678\nPrimer recibo: 197,00 €']],
    [notice, ['Total a pagar: 197,00 €\nTotal a pagar: 199,00 €']],
    [notice, ['Primer recibo: 197,00 USD']],
    [notice, ['Total anual: 197,00 €']],
    [notice, ['Primer recibo: 197,00 €\nFecha de cobro: 01/10/2026\nFecha de cobro: 03/10/2026']],
  ]) assert.equal(await insuranceMailReceipt(mail, 'Línea Directa', 'message', attachments, now), null, `${mail.subject}: ${attachments}`);
});

function portableDocument(lines) {
  const stream = `BT /F1 11 Tf 60 730 Td 14 TL ${lines.map(line => `(${line}) Tj T*`).join('\n')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let bytes = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f '];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(bytes.length).padStart(10, '0')} 00000 n `);
    bytes += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = bytes.length;
  bytes += `xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return new TextEncoder().encode(bytes);
}

test('one Gmail grant imports PayPal and a synthetic insurance renewal PDF and only saves receipt fields', async () => {
  const bytes = portableDocument(['Carta informativa de renovacion', String.raw`P\363liza n. POLICY9182734`, 'Primer Recibo: 197,00 EUR',
    'Fecha de cobro: 04/10/2026', 'Confidential document text.']);
  const saved = [];
  let downloads = 0;
  let listRequests = 0;
  let batches = 0;
  const fetcher = async (value, {headers, credentials, redirect}) => {
    const url = new URL(value);
    assert.equal(url.origin, 'https://gmail.googleapis.com');
    assert.equal(headers.Authorization, 'Bearer synthetic-token');
    assert.equal(credentials, 'omit');
    assert.equal(redirect, 'error');
    if (url.pathname.endsWith('/messages')) {
      listRequests++;
      assert.match(url.searchParams.get('q'), /from:lineadirecta\.es/);
      assert.match(url.searchParams.get('q'), /from:service@intl\.paypal\.com/);
      assert.match(url.searchParams.get('q'), /subject:"renovación"/);
      const ids = ['valid', 'paypal', 'spoofed', 'impostor', 'oversized', 'payment_change'];
      return Response.json({messages: ids.map(id => ({id}))});
    }
    if (url.pathname.endsWith('/attachments/Synthetic_PDF-1')) {
      assert.match(url.pathname, /\/valid\/attachments\//);
      downloads++;
      return Response.json({data: bytes.toBase64({alphabet: 'base64url', omitPadding: true})});
    }
    const id = url.pathname.split('/').at(-1);
    if (id === 'paypal') return Response.json({payload: {mimeType: 'text/plain', headers: [
      {name: 'from', value: 'PayPal <service@intl.paypal.com>'},
      {name: 'subject', value: 'Recibo de su pago a Spotify'},
      {name: 'date', value: notice.date},
      {name: 'authentication-results', value: 'mx.google.com; dmarc=pass header.from=paypal.com'},
    ], body: {data: new TextEncoder().encode('Ha pagado 10,99 € EUR a Spotify\nId. de transacción: SYNTHETIC493020\nDescripción: Spotify Premium')
      .toBase64({alphabet: 'base64url'})}}});
    const domain = id === 'impostor' ? 'lineadirecta.es.example.test' : 'lineadirecta.es';
    return Response.json({payload: {mimeType: 'multipart/mixed', headers: [
      {name: 'from', value: `Línea Directa <no-reply@${domain}>`},
      {name: 'subject', value: id === 'payment_change' ? 'Confirmación forma de pago de la póliza' : notice.subject},
      {name: 'date', value: notice.date},
      {name: 'authentication-results', value: `mx.google.com; dmarc=${id === 'spoofed' ? 'fail' : 'pass'} (p=REJECT) header.from=${domain}`},
    ], parts: [{mimeType: 'text/plain', body: {data: new TextEncoder().encode(notice.text).toBase64({alphabet: 'base64url'})}},
      {mimeType: 'application/pdf', filename: 'renewal.pdf', body: {attachmentId: 'Synthetic_PDF-1',
        size: id === 'oversized' ? maxInsurancePdfBytes + 1 : bytes.length}}]}});
  };
  const readPdf = async data => {
    const task = getDocument({data, disableFontFace: true, useSystemFonts: false, useWasm: false, useWorkerFetch: false});
    try { return await insurancePdfText(task); } finally { await task.destroy(); }
  };
  const result = await importGmailHistory('synthetic-token', text => text, receipts => {
    batches++;
    saved.push(...receipts);
  }, {now, fetcher, readPdf});
  assert.deepEqual(result, {matched: 2, oversized: 0});
  assert.equal(listRequests, 1);
  assert.equal(batches, 1);
  assert.equal(downloads, 1);
  assert.deepEqual(saved, [{source: 'Insurance', merchant: 'Línea Directa', reference: saved[0].reference,
    item: 'Vehicle insurance', cents: 19700, date: '2026-10-04', estimatedDate: false},
  {source: 'PayPal', merchant: 'Spotify', reference: 'SYNTHETIC493020', item: 'Spotify Premium', cents: 1099, date: notice.date}]);
  assert.doesNotMatch(JSON.stringify(saved), /POLICY|Confidential|renewal\.pdf|token/i);
});

test('insurance matching requires an exact euro amount, same insurer and close posting date', async () => {
  const receipt = await insuranceMailReceipt(notice, 'Línea Directa', 'msg', ['Primer recibo: 197,00 €'], now);
  const paid = ["2026-10-14", -19700, '', 'Pago en LINEA DIRECTA ASEGURADORAMADRID ES'];
  const entries = [['expected', paid], ['other-amount', [paid[0], -19701, ...paid.slice(2)]],
    ['receiver', [paid[0], 19700, ...paid.slice(2)]], ['too-late', ['2026-10-15', ...paid.slice(1)]],
    ['too-early', ['2026-09-21', ...paid.slice(1)]], ['different-insurer', [paid[0], paid[1], 'MAPFRE', '']],
    ['paypal', [paid[0], paid[1], 'PAYPAL *LINEA DIRECTA', '']], ['own-transfer', [paid[0], paid[1], 'Línea Directa', 'Traspaso interno emitido']],
    ['reviewed-transfer', paid], ['unknown', [paid[0], paid[1], 'Tienda Directa', '']]];
  assert.deepEqual(insuranceReceiptCandidates(entries, new Map([[receipt.cents, [receipt]]]), {'reviewed-transfer': true}),
    [{id: 'expected', receipt}]);
});
