import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { limitedJson } from './banking.js';
import { guestId } from './workspace.js';

const SESSION = '__Host-bankexpenses-session';
const CHALLENGE = '__Host-bankexpenses-challenge';
const PASSKEY_SESSION_SECONDS = 12 * 60 * 60;
const GOOGLE_SESSION_SECONDS = 30 * 24 * 60 * 60;
const CHALLENGE_SECONDS = 4 * 60;
export const encoded = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();
const base64 = {alphabet: 'base64url', omitPadding: true};

export const googleOnly = env => env.GOOGLE_SIGNIN_ONLY === 'true';

export function randomToken() {
  return crypto.getRandomValues(new Uint8Array(32)).toBase64(base64);
}

export async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))).toHex();
}

export function cookieValue(request, name) {
  return (request.headers.get('cookie') ?? '').split(';').map(part => part.trim())
    .find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function cookie(name, value, seconds, sameSite) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=${sameSite}; Max-Age=${seconds}`;
}

async function signingKey(secret) {
  if (!secret) throw new Error('Missing passkey configuration.');
  const bytes = Uint8Array.fromBase64(secret);
  if (bytes.length !== 32) throw new Error('Invalid passkey configuration.');
  return crypto.subtle.importKey('raw', bytes, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
}

function owner(db) {
  return db.prepare("SELECT 'owner' AS id, credential_id, public_key, counter FROM owner_auth WHERE id = 1").first();
}

export async function inviteGuest(db, origin) {
  const code = randomToken();
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM guest_invites WHERE expires <= ?').bind(now),
    db.prepare('INSERT INTO guest_invites (token_hash, user_id, expires) VALUES (?, ?, ?)')
      .bind(await digest(code), crypto.randomUUID(), now + 48 * 60 * 60_000),
  ]);
  return {url: `${origin}/#invite=${code}`};
}

async function guestInvitation(db, code) {
  if (!encoded.test(typeof code === 'string' ? code : '')) return undefined;
  return db.prepare('SELECT user_id, token_hash FROM guest_invites WHERE token_hash = ? AND expires > ?')
    .bind(await digest(code), Date.now()).first();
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
  if (!encoded.test(token ?? '')) return undefined;
  const session = await env.DB.prepare('SELECT user_id, challenge FROM auth_sessions WHERE token_hash = ? AND revoked = 0 AND expires > ?')
    .bind(await digest(token), Date.now()).first();
  if (googleOnly(env) && (session?.user_id !== 'owner' || !session.challenge.startsWith('google:'))) return;
  return session?.user_id;
}

export async function openSession(db, userId, challenge, enrollment = []) {
  const token = randomToken();
  const now = Date.now();
  const seconds = userId === 'owner' && challenge.startsWith('google:') ? GOOGLE_SESSION_SECONDS : PASSKEY_SESSION_SECONDS;
  const cleanup = db.prepare('DELETE FROM auth_sessions WHERE expires <= ?').bind(now);
  const session = db.prepare('INSERT INTO auth_sessions (token_hash, challenge, expires, user_id) VALUES (?, ?, ?, ?)')
    .bind(await digest(token), challenge, now + seconds * 1000, userId);
  await db.batch([...enrollment, cleanup, session]);
  return cookie(SESSION, token, seconds, 'Lax');
}

export async function signInMode(env) {
  if (await owner(env.DB)) return 'login';
  return activeSetup(env) ? 'setup' : 'locked';
}

async function passkeyMode(env, {code, invite, signup}) {
  const existingOwner = await owner(env.DB);
  if (signup !== undefined) {
    if (signup === true && existingOwner && invite === undefined && code === undefined)
      return {mode: 's', existingOwner};
    return;
  }
  if (invite !== undefined) {
    const guest = existingOwner && await guestInvitation(env.DB, invite);
    if (guest) return {mode: 'g', existingOwner, guest};
    return;
  }
  if (existingOwner) return {mode: 'a', existingOwner};
  if (await setupAllowed(env, code)) return {mode: 'r'};
}

async function options(request, env) {
  const access = await passkeyMode(env, await limitedJson(request, 512));
  if (!access) return {status: 403};
  const {mode, guest} = access;
  const userId = mode === 's' ? crypto.randomUUID() : guest?.user_id;
  const register = mode !== 'a';
  const rpID = new URL(env.APP_ORIGIN).hostname;
  const publicKey = register ? await generateRegistrationOptions({
    rpID, rpName: 'BankExpenses', userName: userId ? `guest-${userId}` : 'owner',
    userDisplayName: userId ? 'BankExpenses personal account' : 'BankExpenses owner',
    ...(userId ? {userID: encoder.encode(userId)} : {}),
    attestationType: 'none', supportedAlgorithmIDs: [-7], timeout: CHALLENGE_SECONDS * 1000,
    authenticatorSelection: {residentKey: 'required', userVerification: 'required'},
  }) : await generateAuthenticationOptions({
    rpID, userVerification: 'required', timeout: CHALLENGE_SECONDS * 1000,
  });
  const value = `${mode}.${publicKey.challenge}.${Date.now() + CHALLENGE_SECONDS * 1000}`;
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env.AUTH_KEY), encoder.encode(`${value}.${userId ?? ''}`)));
  const suffix = mode === 's' ? `.${userId}` : '';
  return {body: {publicKey, register}, cookies: [
    cookie(CHALLENGE, `${value}.${signature.toBase64(base64)}${suffix}`, CHALLENGE_SECONDS, 'Strict'),
  ]};
}

async function confirmedChallenge(request, env, modeExpected, invitedUserId) {
  const [mode, challenge, expires, signature, signupUserId, extra] = (cookieValue(request, CHALLENGE) ?? '').split('.');
  if (mode !== modeExpected || !encoded.test(challenge ?? '') || !encoded.test(signature ?? '') ||
      !/^\d{13}$/.test(expires ?? '') || Number(expires) <= Date.now() || extra !== undefined) return null;
  if (mode === 's' ? !guestId.test(signupUserId ?? '') : signupUserId !== undefined) return null;
  const userId = mode === 's' ? signupUserId : invitedUserId;
  const valid = await crypto.subtle.verify('HMAC', await signingKey(env.AUTH_KEY),
    Uint8Array.fromBase64(signature, base64), encoder.encode(`${mode}.${challenge}.${expires}.${userId ?? ''}`));
  return valid ? {challenge, userId} : null;
}

async function verify(request, env) {
  const {response, ...intent} = await limitedJson(request, 24_000);
  if (typeof response?.id !== 'string' || response.id.length > 1024) return {status: 403};
  const access = await passkeyMode(env, intent);
  if (!access) return {status: 403};
  const {mode, existingOwner, guest} = access;
  const confirmed = await confirmedChallenge(request, env, mode, guest?.user_id);
  if (!confirmed) return {status: 403};
  if (mode === 's') {
    const address = request.headers.get('cf-connecting-ip') ?? 'unknown';
    const {success} = await env.SIGNUP_LIMITER.limit({key: await digest(address)});
    if (!success) return {status: 429};
  }

  const {challenge: expectedChallenge, userId: guestUserId} = confirmed;
  const expected = {response, expectedChallenge, expectedOrigin: env.APP_ORIGIN,
    expectedRPID: new URL(env.APP_ORIGIN).hostname, requireUserVerification: true};
  let userId = guestUserId ?? 'owner';
  const enrollment = [];
  if (mode === 'a') {
    const existing = response.id === existingOwner.credential_id ? existingOwner : await env.DB.prepare(
      'SELECT id, credential_id, public_key, counter FROM guest_auth WHERE credential_id = ?',
    ).bind(response.id).first();
    if (!existing) return {status: 403};
    userId = existing.id;
    const result = await verifyAuthenticationResponse({...expected, credential: {
      id: existing.credential_id, publicKey: Uint8Array.fromBase64(existing.public_key), counter: existing.counter,
    }});
    if (!result.verified) return {status: 403};
    const isOwner = userId === 'owner';
    const updated = await env.DB.prepare(`UPDATE ${isOwner ? 'owner_auth' : 'guest_auth'} SET counter = ? WHERE id = ? AND counter = ?`)
      .bind(result.authenticationInfo.newCounter, isOwner ? 1 : userId, existing.counter).run();
    if (updated.meta.changes !== 1) return {status: 403};
  } else {
    const result = await verifyRegistrationResponse({...expected, supportedAlgorithmIDs: [-7]});
    if (!result.verified) return {status: 403};
    const {id, publicKey, counter} = result.registrationInfo.credential;
    if (guestUserId) {
      if (id === existingOwner.credential_id) return {status: 403};
      enrollment.push(
        env.DB.prepare('INSERT INTO guest_auth (id, credential_id, public_key, counter) VALUES (?, ?, ?, ?)')
          .bind(userId, id, publicKey.toBase64(), counter),
        env.DB.prepare('INSERT INTO guest_sync_state (id) VALUES (?)').bind(userId),
      );
      if (guest) enrollment.push(env.DB.prepare('DELETE FROM guest_invites WHERE token_hash = ?').bind(guest.token_hash));
    } else {
      enrollment.push(env.DB.prepare('INSERT INTO owner_auth (id, credential_id, public_key, counter) VALUES (1, ?, ?, ?)')
        .bind(id, publicKey.toBase64(), counter));
    }
  }

  // The unique challenge constraint consumes it even when a session is signed out.
  const session = await openSession(env.DB, userId, expectedChallenge, enrollment);
  return {cookies: [session, cookie(CHALLENGE, '', 0, 'Strict')]};
}

export async function passkey(request, env, path) {
  if (!env.AUTH_KEY || request.method !== 'POST' || request.headers.get('origin') !== env.APP_ORIGIN)
    return {status: 403};
  try {
    if (path === '/auth/logout' || path === '/auth/passkey/logout') {
      const token = cookieValue(request, SESSION);
      if (encoded.test(token ?? '')) await env.DB.prepare('UPDATE auth_sessions SET revoked = 1 WHERE token_hash = ? AND revoked = 0')
        .bind(await digest(token)).run();
      return {cookies: [cookie(SESSION, '', 0, 'Lax'), cookie(CHALLENGE, '', 0, 'Strict')]};
    }
    if (googleOnly(env)) return {status: 404};
    if (path === '/auth/passkey/options') return await options(request, env);
    if (path === '/auth/passkey/verify') return await verify(request, env);
    return {status: 404};
  } catch {
    return {status: 403};
  }
}
