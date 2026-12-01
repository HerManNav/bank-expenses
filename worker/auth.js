import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { limitedJson } from './banking.js';

const SESSION = '__Host-bankexpenses-session';
const CHALLENGE = '__Host-bankexpenses-challenge';
const SESSION_SECONDS = 12 * 60 * 60;
const CHALLENGE_SECONDS = 4 * 60;
const encoded = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();
const base64 = {alphabet: 'base64url', omitPadding: true};

function randomToken() {
  return crypto.getRandomValues(new Uint8Array(32)).toBase64(base64);
}

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))).toHex();
}

function cookieValue(request, name) {
  return (request.headers.get('cookie') ?? '').split(';').map(part => part.trim())
    .find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

function cookie(name, value, seconds, sameSite) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=${sameSite}; Max-Age=${seconds}`;
}

async function signingKey(secret) {
  if (!secret) throw new Error('Missing passkey configuration.');
  const bytes = Uint8Array.fromBase64(secret);
  if (bytes.length !== 32) throw new Error('Invalid passkey configuration.');
  return crypto.subtle.importKey('raw', bytes, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
}

function owner(db) {
  return db.prepare('SELECT credential_id, public_key, counter FROM owner_auth WHERE id = 1').first();
}

function activeSetup(env) {
  const [hash, expires] = (env.OWNER_SETUP ?? '').split('.');
  return /^[a-f0-9]{64}$/.test(hash) && Number(expires) > Date.now() ? hash : undefined;
}

async function setupAllowed(env, code) {
  const expected = activeSetup(env);
  if (!expected || typeof code !== 'string' || !encoded.test(code)) return false;
  const actual = await digest(code);
  let different = 0;
  for (let i = 0; i < expected.length; i++) different |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return different === 0;
}

export async function signedIn(request, env) {
  const token = cookieValue(request, SESSION);
  return encoded.test(token ?? '') && Boolean(await env.DB.prepare(
    'SELECT 1 FROM auth_sessions WHERE token_hash = ? AND revoked = 0 AND expires > ?',
  ).bind(await digest(token), Date.now()).first());
}

export async function signInMode(env) {
  if (await owner(env.DB)) return 'login';
  return activeSetup(env) ? 'setup' : 'locked';
}

async function options(request, env) {
  const {code} = await limitedJson(request, 512);
  const register = !await owner(env.DB);
  if (register && !await setupAllowed(env, code)) return {status: 403};
  const rpID = new URL(env.APP_ORIGIN).hostname;
  const publicKey = register ? await generateRegistrationOptions({
    rpID, rpName: 'BankExpenses', userName: 'owner', userDisplayName: 'BankExpenses owner',
    attestationType: 'none', supportedAlgorithmIDs: [-7], timeout: CHALLENGE_SECONDS * 1000,
    authenticatorSelection: {residentKey: 'required', userVerification: 'required'},
  }) : await generateAuthenticationOptions({
    rpID, userVerification: 'required', timeout: CHALLENGE_SECONDS * 1000,
  });
  const value = `${register ? 'r' : 'a'}.${publicKey.challenge}.${Date.now() + CHALLENGE_SECONDS * 1000}`;
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env.AUTH_KEY), encoder.encode(value)));
  return {body: {publicKey, register}, cookies: [
    cookie(CHALLENGE, `${value}.${signature.toBase64(base64)}`, CHALLENGE_SECONDS, 'Strict'),
  ]};
}

async function confirmedChallenge(request, env, register) {
  const [mode, challenge, expires, signature, extra] = (cookieValue(request, CHALLENGE) ?? '').split('.');
  if (mode !== (register ? 'r' : 'a') || !encoded.test(challenge ?? '') || !encoded.test(signature ?? '') ||
      !/^\d{13}$/.test(expires ?? '') || Number(expires) <= Date.now() || extra !== undefined) return null;
  const valid = await crypto.subtle.verify('HMAC', await signingKey(env.AUTH_KEY),
    Uint8Array.fromBase64(signature, base64), encoder.encode(`${mode}.${challenge}.${expires}`));
  return valid ? challenge : null;
}

async function verify(request, env) {
  const {response, code} = await limitedJson(request, 24_000);
  const existing = await owner(env.DB);
  const expectedChallenge = await confirmedChallenge(request, env, !existing);
  if (!expectedChallenge || !response || (!existing && !await setupAllowed(env, code))) return {status: 403};

  const expected = {response, expectedChallenge, expectedOrigin: env.APP_ORIGIN,
    expectedRPID: new URL(env.APP_ORIGIN).hostname, requireUserVerification: true};
  let enrollment;
  if (existing) {
    if (response.id !== existing.credential_id) return {status: 403};
    const result = await verifyAuthenticationResponse({...expected, credential: {
      id: existing.credential_id, publicKey: Uint8Array.fromBase64(existing.public_key), counter: existing.counter,
    }});
    if (!result.verified) return {status: 403};
    const updated = await env.DB.prepare(
      'UPDATE owner_auth SET counter = ? WHERE id = 1 AND counter = ?',
    ).bind(result.authenticationInfo.newCounter, existing.counter).run();
    if (updated.meta.changes !== 1) return {status: 403};
  } else {
    const result = await verifyRegistrationResponse({...expected, supportedAlgorithmIDs: [-7]});
    if (!result.verified) return {status: 403};
    const {id, publicKey, counter} = result.registrationInfo.credential;
    enrollment = env.DB.prepare(
      'INSERT INTO owner_auth (id, credential_id, public_key, counter) VALUES (1, ?, ?, ?)',
    ).bind(id, publicKey.toBase64(), counter);
  }

  // The unique challenge constraint consumes it even when a session is signed out.
  const token = randomToken();
  const cleanup = env.DB.prepare('DELETE FROM auth_sessions WHERE expires <= ?').bind(Date.now());
  const session = env.DB.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires) VALUES (?, ?, ?)')
    .bind(await digest(token), expectedChallenge, Date.now() + SESSION_SECONDS * 1000);
  await env.DB.batch(enrollment ? [enrollment, cleanup, session] : [cleanup, session]);
  return {cookies: [cookie(SESSION, token, SESSION_SECONDS, 'Lax'), cookie(CHALLENGE, '', 0, 'Strict')]};
}

export async function passkey(request, env, path) {
  if (!env.AUTH_KEY || request.method !== 'POST' || request.headers.get('origin') !== env.APP_ORIGIN)
    return {status: 403};
  try {
    if (path === '/auth/passkey/options') return await options(request, env);
    if (path === '/auth/passkey/verify') return await verify(request, env);
    if (path === '/auth/passkey/logout') {
      const token = cookieValue(request, SESSION);
      if (encoded.test(token ?? '')) await env.DB.prepare('UPDATE auth_sessions SET revoked = 1 WHERE token_hash = ? AND revoked = 0')
        .bind(await digest(token)).run();
      return {cookies: [cookie(SESSION, '', 0, 'Lax'), cookie(CHALLENGE, '', 0, 'Strict')]};
    }
    return {status: 404};
  } catch {
    return {status: 403};
  }
}
