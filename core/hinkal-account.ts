import {getAddress, keccak256, Signature, toUtf8Bytes, verifyMessage} from 'ethers';
import {z} from 'zod';
import {getHinkalCrypto} from './hinkal-crypto-runtime';
import {HINKAL_FIELD} from './hinkal-evm-commitments';

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress);
const digest = z.string().regex(/^0x[0-9a-f]{64}$/);
const field = z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(x => BigInt(x) < HINKAL_FIELD);
export const hinkalEnrollmentRequestSchema = z.object({
  kind: z.literal('drivekey-hinkal-enrollment'), version: z.literal(1), chainId: z.literal(1),
  keyProfile: z.literal('hinkal-sdk-v1'), requestId: z.string().uuid(), deviceId: z.string().uuid(),
  owner: address, challenge: digest, createdAtMs: z.number().int().safe().nonnegative(),
  expiresAtMs: z.number().int().safe().nonnegative(),
}).strict();
export type HinkalEnrollmentRequest = z.infer<typeof hinkalEnrollmentRequestSchema>;
export function validateHinkalEnrollmentRequest(input: unknown, nowMs = Date.now()) {
  const r = hinkalEnrollmentRequestSchema.parse(input);
  if (!Number.isSafeInteger(nowMs) || r.createdAtMs > nowMs || nowMs >= r.expiresAtMs ||
      r.expiresAtMs <= r.createdAtMs || r.expiresAtMs - r.createdAtMs > 600000) {
    throw Error('Hinkal enrollment approval expired or has an invalid clock.');
  }
  return r;
}
export function hinkalEnrollmentFingerprint(input: unknown) {
  const r = hinkalEnrollmentRequestSchema.parse(input);
  return keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal enrollment request v1', r.chainId,
    r.keyProfile, r.requestId, r.deviceId, r.owner, r.challenge, r.createdAtMs, r.expiresAtMs])));
}
const bodySchema = z.object({
  kind: z.literal('drivekey-hinkal-account'), version: z.literal(1), chainId: z.literal(1),
  keyProfile: z.literal('hinkal-sdk-v1'), deviceId: z.string().uuid(), owner: address,
  spendingPublicKey: z.tuple([field, field]), requestId: z.string().uuid(), requestFingerprint: digest,
  enrolledAt: z.string().datetime(),
}).strict();
export const hinkalAccountSchema = bodySchema.extend({
  ownerAttestation: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
  spendingAttestation: z.object({R8: z.tuple([field, field]), S: field}).strict(),
}).strict();
export type HinkalAccount = z.infer<typeof hinkalAccountSchema>;
export type HinkalAccountBody = z.infer<typeof bodySchema>;
export function hinkalAccountBody(input: unknown) { return bodySchema.parse(input); }
export function hinkalAccountDigest(input: HinkalAccountBody) {
  const a = bodySchema.parse(input);
  return keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal public account v1', a.chainId,
    a.keyProfile, a.deviceId, a.owner, a.spendingPublicKey, a.requestId, a.requestFingerprint, a.enrolledAt])));
}
export function hinkalEnrollmentMessage(body: HinkalAccountBody) {
  return `DriveKey Hinkal public enrollment v1\n${hinkalAccountDigest(body)}\nPublic key enrollment only. This does not authorize a transaction.`;
}
/** Stable across backup restoration and re-enrollment of the same vault. */
export function hinkalAccountId(input: unknown) {
  const a = hinkalAccountSchema.parse(input);
  return keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal account identity v1', a.chainId,
    a.keyProfile, a.deviceId, a.owner, a.spendingPublicKey])));
}
export async function verifyHinkalAccount(input: unknown) {
  const a = hinkalAccountSchema.parse(input);
  const {ownerAttestation, spendingAttestation, ...body} = a;
  const signature = Signature.from(ownerAttestation);
  if (signature.serialized.toLowerCase() !== ownerAttestation.toLowerCase() ||
      getAddress(verifyMessage(hinkalEnrollmentMessage(body), signature)) !== a.owner) {
    throw Error('Hinkal account owner attestation is invalid.');
  }
  const crypto = await getHinkalCrypto();
  if (!crypto.verify(BigInt(hinkalAccountDigest(body)) % HINKAL_FIELD,
    {R8: spendingAttestation.R8.map(BigInt) as [bigint, bigint], S: BigInt(spendingAttestation.S)},
    a.spendingPublicKey.map(BigInt) as [bigint, bigint])) {
    throw Error('Hinkal account spending-key attestation is invalid.');
  }
  return {account: a, accountId: hinkalAccountId(a), ownerAttestationVerified: true as const,
    spendingAttestationVerified: true as const, transactionAuthorized: false as const};
}
export async function verifyHinkalEnrollment(input: unknown, requestInput: unknown, nowMs = Date.now()) {
  const request = validateHinkalEnrollmentRequest(requestInput, nowMs), verified = await verifyHinkalAccount(input);
  const a = verified.account, signedAt = Date.parse(a.enrolledAt);
  if (a.deviceId !== request.deviceId || a.owner !== request.owner || a.requestId !== request.requestId ||
      a.requestFingerprint !== hinkalEnrollmentFingerprint(request) || signedAt < request.createdAtMs ||
      signedAt >= request.expiresAtMs || signedAt > nowMs) {
    throw Error('Hinkal enrollment response differs from the approved request.');
  }
  return verified;
}
