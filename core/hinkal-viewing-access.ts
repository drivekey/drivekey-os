// Shared browser/offline format. The spending-vault password is never used here.
import {decodeBase64, encodeBase64, getAddress, keccak256, Signature, toUtf8Bytes, verifyMessage} from 'ethers';
import {z} from 'zod';
import {hinkalAccountId, hinkalEnrollmentRequestSchema, verifyHinkalAccount} from './hinkal-account';
import {parseStrictPublicJson} from './strict-public-json';

export const HINKAL_VIEWING_DISCLOSURE = 'Online viewing access reveals balances and links activity; it cannot sign spending transactions.';
const digest = z.string().regex(/^0x[0-9a-f]{64}$/);
export const hinkalViewingExportRequestSchema = hinkalEnrollmentRequestSchema.extend({
  kind: z.literal('drivekey-hinkal-viewing-export'), accountId: digest,
  acknowledgement: z.literal(HINKAL_VIEWING_DISCLOSURE),
}).strict();
export function hinkalViewingExportFingerprint(input: unknown) {
  const r = hinkalViewingExportRequestSchema.parse(input);
  return keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal viewing export v1', r])));
}
export const hinkalViewingEnvelopeBodySchema = z.object({
  kind: z.literal('drivekey-hinkal-viewing-access'), version: z.literal(1), chainId: z.literal(1), keyProfile: z.literal('hinkal-sdk-v1'),
  owner: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress), deviceId: z.string().uuid(), accountId: digest,
  createdAt: z.string().datetime(), requestFingerprint: digest,
  kdf: z.object({name: z.literal('PBKDF2-SHA256'), iterations: z.literal(600000), salt: z.string().regex(/^[0-9a-f]{32}$/)}).strict(),
  cipher: z.object({name: z.literal('AES-256-GCM'), iv: z.string().regex(/^[0-9a-f]{24}$/),
    ciphertext: z.string().max(4096).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).strict(),
}).strict();
export const hinkalViewingAccessSchema = hinkalViewingEnvelopeBodySchema.extend({
  ownerAttestation: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
}).strict();
export type HinkalViewingEnvelopeBody = z.infer<typeof hinkalViewingEnvelopeBodySchema>;
const secretSchema = z.object({kind: z.literal('drivekey-hinkal-viewing-secret'), version: z.literal(1),
  accountId: digest, nullifyingKey: z.string().regex(/^[1-9][0-9]{0,75}$/).refine(x => BigInt(x) < 2n ** 250n),
  spendingPublicKey: z.tuple([z.string().regex(/^[0-9]+$/), z.string().regex(/^[0-9]+$/)]),
}).strict();
function hex(bytes: Uint8Array) { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }
function bytes(hexText: string) { return Uint8Array.from(hexText.match(/../g)!, x => parseInt(x, 16)); }
function passwordBytes(password: string) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw Error('Use a separate viewing passphrase of 12 to 256 characters.');
  return new TextEncoder().encode(password);
}
async function viewingKey(password: string, salt: Uint8Array) {
  const raw = passwordBytes(password);
  try {
    const material = await globalThis.crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveKey']);
    return await globalThis.crypto.subtle.deriveKey({name: 'PBKDF2', hash: 'SHA-256', salt: Uint8Array.from(salt), iterations: 600000},
      material, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
  } finally { raw.fill(0); }
}
function aad(body: Omit<HinkalViewingEnvelopeBody, 'cipher'> & {cipher: {name: 'AES-256-GCM'; iv: string; ciphertext?: string}}) {
  return new TextEncoder().encode(JSON.stringify(['DriveKey Hinkal viewing access v1', body.version, body.chainId,
    body.keyProfile, body.owner, body.deviceId, body.accountId, body.createdAt, body.requestFingerprint,
    body.kdf.name, body.kdf.iterations, body.kdf.salt, body.cipher.name, body.cipher.iv]));
}
export function hinkalViewingAttestationMessage(input: unknown) {
  const body = hinkalViewingEnvelopeBodySchema.parse(input);
  return `DriveKey Hinkal viewing access v1\n${keccak256(toUtf8Bytes(JSON.stringify(body)))}\nViewing data only. No spending authority.`;
}
/** Called only by the offline export worker while it holds the viewing key. */
export async function encryptHinkalViewingSecret(args: {account: unknown; requestFingerprint: string; nullifyingKey: bigint; viewingPassword: string}) {
  const {account, accountId} = await verifyHinkalAccount(args.account);
  const secret = secretSchema.parse({kind: 'drivekey-hinkal-viewing-secret', version: 1, accountId,
    nullifyingKey: args.nullifyingKey.toString(), spendingPublicKey: account.spendingPublicKey});
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16)), iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const body = {kind: 'drivekey-hinkal-viewing-access' as const, version: 1 as const, chainId: 1 as const, keyProfile: account.keyProfile,
    owner: account.owner, deviceId: account.deviceId, accountId, createdAt: new Date().toISOString(), requestFingerprint: args.requestFingerprint,
    kdf: {name: 'PBKDF2-SHA256' as const, iterations: 600000 as const, salt: hex(salt)},
    cipher: {name: 'AES-256-GCM' as const, iv: hex(iv)}};
  const plain = new TextEncoder().encode(JSON.stringify(secret));
  try {
    const key = await viewingKey(args.viewingPassword, salt);
    const ciphertext = new Uint8Array(await globalThis.crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: aad(body)}, key, plain));
    return hinkalViewingEnvelopeBodySchema.parse({...body, cipher: {...body.cipher, ciphertext: encodeBase64(ciphertext)}});
  } finally { plain.fill(0); }
}
export async function verifyHinkalViewingAccess(input: unknown, accountInput: unknown) {
  const envelope = hinkalViewingAccessSchema.parse(input), {account} = await verifyHinkalAccount(accountInput);
  const {ownerAttestation, ...body} = envelope;
  const signature = Signature.from(ownerAttestation);
  if (envelope.accountId !== hinkalAccountId(account) || envelope.owner !== account.owner || envelope.deviceId !== account.deviceId ||
      signature.serialized.toLowerCase() !== ownerAttestation.toLowerCase() ||
      getAddress(verifyMessage(hinkalViewingAttestationMessage(body), signature)) !== account.owner) {
    throw Error('Hinkal viewing access is not attested by the enrolled wallet.');
  }
  return envelope;
}
/** Browser-local unlock. Do not send the viewing passphrase to an application server. */
export async function decryptHinkalViewingAccess(input: unknown, accountInput: unknown, viewingPassword: string) {
  const envelope = await verifyHinkalViewingAccess(input, accountInput);
  const {account} = await verifyHinkalAccount(accountInput);
  const ciphertext = decodeBase64(envelope.cipher.ciphertext);
  if (encodeBase64(ciphertext) !== envelope.cipher.ciphertext) throw Error('Noncanonical Hinkal viewing ciphertext.');
  let plain: Uint8Array | undefined;
  try {
    const key = await viewingKey(viewingPassword, bytes(envelope.kdf.salt));
    plain = new Uint8Array(await globalThis.crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes(envelope.cipher.iv), additionalData: aad(envelope)}, key, Uint8Array.from(ciphertext)));
    const secret = secretSchema.parse(parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true}).decode(plain), 2048));
    if (secret.accountId !== envelope.accountId || secret.spendingPublicKey.some((x, i) => x !== account.spendingPublicKey[i])) throw Error('Viewing data belongs to another Hinkal account.');
    return {accountId: secret.accountId, nullifyingKey: secret.nullifyingKey, spendingPublicKey: secret.spendingPublicKey,
      viewingOnly: true as const, spendingAuthorized: false as const};
  } catch { throw Error('Incorrect viewing passphrase or damaged Hinkal viewing access.'); }
  finally { plain?.fill(0); }
}
