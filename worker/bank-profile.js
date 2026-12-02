import 'reflect-metadata';
import { KeyUsageFlags, KeyUsagesExtension, X509CertificateGenerator } from '@peculiar/x509';
import { banking, applicationIdPattern } from './banking.js';
import { AppError } from './vault.js';

const profileName = 'bank-application';
const rsa = {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'};

async function createCredentials() {
  const keys = await crypto.subtle.generateKey({...rsa, modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1])}, true, ['sign', 'verify']);
  const serial = crypto.getRandomValues(new Uint8Array(16));
  serial[0] = (serial[0] & 0x3f) | 0x40;
  const now = Date.now();
  const certificate = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=BankExpenses personal banking', serialNumber: serial.toHex(), keys, signingAlgorithm: rsa,
    notBefore: new Date(now - 300_000), notAfter: new Date(now + 365 * 86_400_000),
    extensions: [new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true)],
  }, crypto);
  const bytes = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey));
  const encoded = bytes.toBase64().match(/.{1,64}/g).join('\n');
  return {certificate: certificate.toString('pem'), privateKey: `-----BEGIN PRIVATE KEY-----\n${encoded}\n-----END PRIVATE KEY-----`};
}

export const guestProfile = store => store.read(profileName);

export function prepareCertificate(store) {
  return store.lease(async () => {
    let profile = await guestProfile(store);
    if (!profile) {
      profile = await createCredentials();
      await store.write(profileName, profile);
    }
    return {certificate: profile.certificate};
  });
}

export async function bankClient(env, store, profile) {
  if (store.owner) return banking(env);
  const saved = profile ?? await guestProfile(store);
  if (!saved?.applicationId) throw new AppError('Register your Enable Banking application from Connect bank first.');
  return banking({APP_ORIGIN: env.APP_ORIGIN, ENABLE_BANKING_APP_ID: saved.applicationId,
    ENABLE_BANKING_PRIVATE_KEY: saved.privateKey}, `${env.APP_ORIGIN}${store.callbackPath}`);
}

export function saveApplication(env, store, applicationId) {
  if (typeof applicationId !== 'string' || !applicationIdPattern.test(applicationId))
    throw new AppError('Enter the application ID from your Enable Banking Control Panel.');
  return store.lease(async () => {
    const profile = await guestProfile(store);
    if (!profile) throw new AppError('Create your public certificate first.');
    const saved = {...profile, applicationId: applicationId.toLowerCase()};
    if (profile.applicationId && profile.applicationId !== saved.applicationId)
      throw new AppError('This workspace already has an Enable Banking application registered.');
    const client = await bankClient(env, store, saved);
    await client.check();
    await store.write(profileName, saved);
    return {ready: true};
  });
}
