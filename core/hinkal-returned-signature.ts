import {getAddress} from 'ethers';
import {getHinkalCrypto} from './hinkal-crypto-runtime';
import {inspectHinkalEnvelope} from './hinkal-envelope';
import type {z} from 'zod';
import type {hinkalSwapResponseSchema} from './hinkal-swap-protocol';

type ResponseFields = Omit<z.infer<typeof hinkalSwapResponseSchema>, 'kind'|'version'> & {kind: string;version:1|2};
type RequestFields = {version:1|2;requestId: string; deviceId: string; owner: string; envelope: string;
  intent: {createdAtMs: number; expiresAtMs: number}};

export async function verifyHinkalReturnedSignature<T extends ResponseFields>(response: T, request: RequestFields,
  approvedFingerprint: string, enrolledSpendingPublicKey: readonly [string, string], acceptedProviderSigner: string,
  nowMs = Date.now()) {
  return verify(response, request, approvedFingerprint, enrolledSpendingPublicKey, acceptedProviderSigner, nowMs, true);
}

/** Read-only recovery: validates when the signature was made, but cannot authorize
 * a new relay call after expiry. Submission must use the fresh verifier above. */
export async function verifyHistoricalHinkalReturnedSignature<T extends ResponseFields>(response: T, request: RequestFields,
  approvedFingerprint: string, enrolledSpendingPublicKey: readonly [string, string], acceptedProviderSigner: string,
  nowMs = Date.now()) {
  return verify(response, request, approvedFingerprint, enrolledSpendingPublicKey, acceptedProviderSigner, nowMs, false);
}

async function verify<T extends ResponseFields>(response: T, request: RequestFields,
  approvedFingerprint: string, enrolledSpendingPublicKey: readonly [string, string], acceptedProviderSigner: string,
  nowMs: number, requireFresh: boolean) {
  if((request.version!==1&&request.version!==2)||response.version!==request.version)throw Error('Hinkal response version differs from its request.');
  const envelope = inspectHinkalEnvelope(request.envelope, acceptedProviderSigner);
  const signedAt = Date.parse(response.signedAt);
  if (!Number.isSafeInteger(nowMs) || signedAt < request.intent.createdAtMs || signedAt >= request.intent.expiresAtMs ||
      signedAt > nowMs || (requireFresh && nowMs >= request.intent.expiresAtMs) ||
      response.requestId !== request.requestId || response.deviceId !== request.deviceId ||
      getAddress(response.owner) !== request.owner || response.fingerprint !== approvedFingerprint ||
      response.jobId !== envelope.payload.jobId || response.signedMessageHash !== envelope.payload.signedMessageHash ||
      response.spendingPublicKey.some((x, i) => x !== enrolledSpendingPublicKey[i])) {
    throw Error('Hinkal response differs from the approved request, enrolled key or validity window.');
  }
  const crypto = await getHinkalCrypto();
  if (!crypto.verify(BigInt(response.signedMessageHash),
    {R8: [BigInt(response.eddsaSignature.R8[0]), BigInt(response.eddsaSignature.R8[1])], S: BigInt(response.eddsaSignature.S)},
    [BigInt(response.spendingPublicKey[0]), BigInt(response.spendingPublicKey[1])])) {
    throw Error('Invalid Hinkal spending signature.');
  }
  return {response, signatureVerified: true as const, providerSignatureVerified: true as const,
    settlementVerified: false as const};
}

