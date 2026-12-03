import { decodeWords } from './mail-parser/postal-mime.js';
import { gmailScope, importGmailHistory } from './gmail-history.js';

const approve = document.getElementById('gmail-authorize');
const skip = document.getElementById('gmail-skip');
const status = document.getElementById('gmail-status');
const input = new URLSearchParams(location.search);
const resume = new URL('/', location.origin);
const id = input.get('workspace');
if (id) resume.searchParams.set('workspace', id);
const month = input.get('month');
if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) resume.searchParams.set('month', month);
resume.searchParams.set('gmailSync', '1');

function message(value, error = false) {
  status.textContent = value;
  status.classList.toggle('error', error);
}

async function historyRequest(body) {
  const options = body === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)};
  const response = await fetch('/api/gmail-history', {...options, cache: 'no-store'});
  if (response.status === 403) throw new Error('Return to BankExpenses and sign in again.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'BankExpenses could not finish the receipt import.');
  return result;
}

function loadGoogle() {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.addEventListener('load', () => {
      const client = window.google?.accounts?.oauth2;
      if (client) resolve(client);
      else reject(new Error('Google could not load. You can still sync PayPal.'));
    }, {once: true});
    script.addEventListener('error', () => reject(new Error('Google could not load. You can still sync PayPal.')), {once: true});
    document.head.append(script);
  });
}

let oauth;
let tokenClient;
let canSave = false;

function retry(error) {
  message(error, true);
  approve.disabled = !tokenClient;
  skip.disabled = false;
}

skip.addEventListener('click', async () => {
  skip.disabled = approve.disabled = true;
  try {
    if (canSave) await historyRequest({action: 'skip'});
    location.replace(resume.href);
  } catch (error) { retry(error.message); }
});

approve.addEventListener('click', () => {
  if (!tokenClient) return;
  approve.disabled = skip.disabled = true;
  message('Waiting for Google approval…');
  try { tokenClient.requestAccessToken({prompt: 'select_account'}); }
  catch { retry('Google could not open the approval window. Try again.'); }
});

try {
  const {clientId, state} = await historyRequest();
  canSave = Boolean(clientId);
  if (!clientId) { message('Gmail connections are unavailable. You can still sync PayPal.'); }
  else if (state?.status === 'complete') location.replace(resume.href);
  else {
    oauth = await loadGoogle();
    tokenClient = oauth.initTokenClient({client_id: clientId, scope: gmailScope, include_granted_scopes: false,
      error_callback: () => retry('Google did not finish the approval. Try again or sync without Gmail.'),
      callback: async grant => {
        if (grant.error || !grant.access_token || !oauth.hasGrantedAllScopes(grant, gmailScope)) {
          retry('Gmail access was declined. You can still sync PayPal.');
          return;
        }
        message('Finding PayPal receipts in Gmail…');
        try {
          const result = await importGmailHistory(grant.access_token, decodeWords, receipts => historyRequest({action: 'save', receipts}));
          await historyRequest({action: 'complete', ...result});
          location.replace(resume.href);
        } catch (error) { retry(error.message); }
      }});
    message('Choose the Google account that receives your PayPal receipts.');
    approve.disabled = false;
  }
} catch (error) { retry(error.message); }
