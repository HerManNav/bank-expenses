import { cookie, cookieValue, digest, encoded, openSession, randomToken, signedIn } from './auth.js';
import { limitedJson } from './banking.js';
import { guestId } from './workspace.js';

const AUTHORIZATION_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const CALLBACK = '/auth/google/callback';
const REQUEST_COOKIE = '__Host-bankexpenses-google-request';
const OAUTH_COOKIE = '__Host-bankexpenses-google-oauth';
const REQUEST_SECONDS = 10 * 60;
const base64 = {alphabet: 'base64url', omitPadding: true};
const linkFailures = new Map([
  ['declined', 'Google did not approve the request.'],
  ['request', 'The linking request expired or returned to a different browser.'],
  ['owner-session', 'The BankExpenses owner session expired during linking.'],
  ['invalid_client', 'Google rejected the configured OAuth client.'],
  ['invalid_grant', 'Google rejected the authorization code or its verification.'],
  ['redirect_uri_mismatch', 'Google rejected the configured callback address.'],
  ['exchange', 'Google could not exchange the authorization code.'],
  ['token-service', 'BankExpenses could not reach Google’s authorization service.'],
  ['token', 'Google did not return a readable identity token.'],
  ['nonce', 'Google returned a verification value for a different request.'],
  ['claims', 'The Google identity token did not match this app or was expired.'],
  ['keys', 'Google’s identity signing key was unavailable.'],
  ['signature', 'BankExpenses could not verify Google’s identity signature.'],
  ['account', 'The owner account changed during linking. Refresh the dashboard and check again.'],
  ['service', 'BankExpenses encountered an error while processing Google’s response.'],
]);

export const googleLinkFailure = issue => linkFailures.get(issue) ?? 'Try again in your regular browser.';

const googleCookie = (name, value, seconds) => cookie(name, value, seconds, 'Lax');

export async function googleMode(env) {
  if (!env.AUTH_KEY || !env.GOOGLE_SIGNIN_CLIENT_ID || !env.GOOGLE_SIGNIN_CLIENT_SECRET) return;
  const account = await env.DB.prepare('SELECT google_subject FROM owner_auth WHERE id = 1').first();
  if (account) return account.google_subject ? 'login' : 'link';
}

function parseCookie(request, name, size) {
  const parts = (cookieValue(request, name) ?? '').split('.');
  return parts.length === size ? parts : [];
}

async function beginOAuth(env, intent) {
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  const sha256 = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const url = new URL(AUTHORIZATION_URL);
  url.search = new URLSearchParams({client_id: env.GOOGLE_SIGNIN_CLIENT_ID, redirect_uri: env.APP_ORIGIN + CALLBACK,
    response_type: 'code', scope: 'openid email', prompt: 'select_account', state, nonce,
    code_challenge_method: 'S256', code_challenge: new Uint8Array(sha256).toBase64(base64)});
  return {location: url.href,
    cookies: [googleCookie(OAUTH_COOKIE, `${intent}.${state}.${nonce}.${verifier}`, REQUEST_SECONDS)]};
}

function jwtJson(segment) {
  return JSON.parse(new TextDecoder().decode(Uint8Array.fromBase64(segment, base64)));
}

async function verifiedSubject(env, code, nonce, verifier) {
  // Workers can return redirects for rejection by the status checks without following them.
  const options = {redirect: 'manual', signal: AbortSignal.timeout(10_000)};
  const token = await fetch(TOKEN_URL, {...options, method: 'POST', body: new URLSearchParams({code,
    client_id: env.GOOGLE_SIGNIN_CLIENT_ID, client_secret: env.GOOGLE_SIGNIN_CLIENT_SECRET,
    redirect_uri: env.APP_ORIGIN + CALLBACK, grant_type: 'authorization_code', code_verifier: verifier})}).catch(() => null);
  if (!token) return {issue: 'token-service'};
  const payload = await token.json().catch(() => null);
  if (!token.ok) {
    const error = payload?.error;
    return {issue: ['invalid_client', 'invalid_grant', 'redirect_uri_mismatch'].includes(error) ? error : 'exchange'};
  }
  const idToken = payload?.id_token;
  if (typeof idToken !== 'string' || idToken.length > 12_000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(idToken)) return {issue: 'token'};
  const [headerPart, claimsPart, signature] = idToken.split('.');
  const header = jwtJson(headerPart);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return {issue: 'token'};
  const claims = jwtJson(claimsPart);
  const now = Math.floor(Date.now() / 1000);
  if (claims.nonce !== nonce) return {issue: 'nonce'};
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) ||
      claims.aud !== env.GOOGLE_SIGNIN_CLIENT_ID || (claims.azp !== undefined && claims.azp !== claims.aud) ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
      !Number.isSafeInteger(claims.iat) || claims.iat > now + 60 ||
      typeof claims.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(claims.sub)) return {issue: 'claims'};
  const keysResponse = await fetch(KEYS_URL, options).catch(() => null);
  if (!keysResponse?.ok) return {issue: 'keys'};
  const keySet = await keysResponse.json().catch(() => null);
  const jwk = keySet?.keys?.find(key => key.kid === header.kid && key.kty === 'RSA' && key.alg === 'RS256' && key.use === 'sig');
  if (!jwk) return {issue: 'keys'};
  const algorithm = {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'};
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['verify']);
  const signed = new TextEncoder().encode(`${headerPart}.${claimsPart}`);
  const verified = await crypto.subtle.verify(algorithm, key, Uint8Array.fromBase64(signature, base64), signed);
  return verified ? {subject: claims.sub} : {issue: 'signature'};
}

async function start(request, env) {
  const {success} = await env.SIGNUP_LIMITER.limit({key: `google:${await digest(request.headers.get('cf-connecting-ip') ?? 'unknown')}`});
  if (!success) return {status: 429};
  const {workspace} = await limitedJson(request, 128);
  const id = randomToken();
  const browser = randomToken();
  const {location, cookies} = await beginOAuth(env, id);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM owner_google_requests WHERE expires <= ?').bind(now),
    env.DB.prepare('INSERT INTO owner_google_requests (id, browser_hash, workspace, expires) VALUES (?, ?, ?, ?)')
      .bind(id, await digest(browser), typeof workspace === 'string' && guestId.test(workspace) ? workspace : null,
        now + REQUEST_SECONDS * 1000),
  ]);
  return {body: {url: location}, cookies: [...cookies, googleCookie(REQUEST_COOKIE, `${id}.${browser}`, REQUEST_SECONDS)]};
}

const linkRetry = (mode, issue) => mode === 'link' ? {location: `/?${new URLSearchParams({google: 'retry', issue})}`} : undefined;

async function callback(request, env, url, mode) {
  const [intent, state, nonce, verifier] = parseCookie(request, OAUTH_COOKIE, 4);
  const codes = url.searchParams.getAll('code');
  const states = url.searchParams.getAll('state');
  if (url.searchParams.has('error')) return linkRetry(mode, 'declined');
  if (![state, nonce, verifier].every(value => encoded.test(value)) || states.length !== 1 || states[0] !== state ||
      codes.length !== 1 || !codes[0] || codes[0].length > 4096) return linkRetry(mode, 'request');
  const [requestId, browser] = parseCookie(request, REQUEST_COOKIE, 2);
  if (intent === 'link') {
    if (mode !== 'link' || await signedIn(request, env) !== 'owner') return linkRetry(mode, 'owner-session');
  } else if (mode !== 'login' || intent !== requestId || !encoded.test(intent) || !encoded.test(browser)) return;

  const {subject, issue} = await verifiedSubject(env, codes[0], nonce, verifier);
  if (!subject) return linkRetry(mode, issue);
  if (intent === 'link') {
    const result = await env.DB.prepare('UPDATE owner_auth SET google_subject = ? WHERE id = 1 AND google_subject IS NULL')
      .bind(subject).run();
    return result.meta.changes === 1 ? {location: '/?google=linked'} : linkRetry(mode, 'account');
  }

  const consumed = await env.DB.prepare(`DELETE FROM owner_google_requests
    WHERE id = ? AND browser_hash = ? AND expires > ?
      AND EXISTS (SELECT 1 FROM owner_auth WHERE id = 1 AND google_subject = ?) RETURNING workspace`)
    .bind(intent, await digest(browser), Date.now(), subject).first();
  if (!consumed) return;
  const session = await openSession(env.DB, 'owner', `google:${intent}`);
  return {location: consumed.workspace ? `/?${new URLSearchParams({workspace: consumed.workspace})}` : '/',
    cookies: [session, googleCookie(REQUEST_COOKIE, '', 0)]};
}

export async function googleAuth(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  if (method === 'POST' && request.headers.get('origin') !== env.APP_ORIGIN) return {status: 403};
  const mode = await googleMode(env);
  if (!mode) return {status: 404};

  if (path === CALLBACK && method === 'GET') {
    let result;
    try { result = await callback(request, env, url, mode); }
    catch { result = linkRetry(mode, 'service'); }
    return {location: result?.location ?? '/?google=retry',
      cookies: [googleCookie(OAUTH_COOKIE, '', 0), ...(result?.cookies ?? [])]};
  }
  if (path === '/auth/google/link' && method === 'POST') {
    if (mode !== 'link' || await signedIn(request, env) !== 'owner') return {status: 403};
    const {location, cookies} = await beginOAuth(env, 'link');
    return {authorizationUrl: location, cookies};
  }
  if (mode !== 'login') return {status: 404};
  if (path === '/auth/google/start' && method === 'POST') return start(request, env);
  return {status: 404};
}
