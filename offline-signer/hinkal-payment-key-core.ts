// OFFLINE KEY PROCESS ONLY. Production policy cannot be supplied by imported media.
import {getAddress, getBytes} from 'ethers';
import {hinkalPaymentFingerprint, parseHinkalPaymentRequest,parseHinkalPaymentRequestV2} from '../core/hinkal-payment-protocol';
import {reviewHinkalPrivatePayment,inspectHinkalPaymentSelectedGross, type HinkalPaymentPolicy} from '../core/hinkal-payment-review';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession, HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';
import {HINKAL_RELEASE_POLICY} from '../core/hinkal-release-policy';

export const HINKAL_PAYMENT_SIGNING_POLICY: Readonly<HinkalPaymentPolicy> | null = HINKAL_RELEASE_POLICY?.payment ?? null;
export async function signHinkalPayment(input: unknown, vault: unknown, password: string, approvedFingerprint: string) {
  if (!HINKAL_PAYMENT_SIGNING_POLICY) throw Error('Hinkal payment signing policy is not accepted for release.');
  return signHinkalPaymentWithPolicy(parseHinkalPaymentRequestV2(input), vault, password, approvedFingerprint, HINKAL_PAYMENT_SIGNING_POLICY);
}
/** Policy injection is for the synthetic test harness, never from USB or UI. */
export async function signHinkalPaymentWithPolicy(input: unknown, vaultInput: unknown, password: string,
  approvedFingerprint: string, policy: Readonly<HinkalPaymentPolicy>) {
  const request = parseHinkalPaymentRequest(input), vault = multiVaultSchema.parse(vaultInput);
  const fingerprint = hinkalPaymentFingerprint(request);
  const check = () => {
    const now = Date.now();
    if (fingerprint !== approvedFingerprint || request.deviceId !== vault.public.deviceId ||
        request.owner !== getAddress(vault.public.evmAddress) || now < request.intent.createdAtMs || now >= request.intent.expiresAtMs) {
      throw Error('Hinkal payment approval, wallet, device or expiry changed.');
    }
  };
  check();
  await inspectHinkalPaymentSelectedGross({...request,policy});check();
  let retainedSolSecret: Uint8Array | undefined;
  let session: Awaited<ReturnType<typeof createHinkalSpendingSession>> | undefined;
  try {
    const keys = await unlockMultiVault(vault, password);
    const storage = Object.getOwnPropertyDescriptor(keys.sol, '_keypair')?.value;
    const secret = storage && Object.getOwnPropertyDescriptor(storage, 'secretKey')?.value;
    if (!(secret instanceof Uint8Array) || secret.byteLength !== 64) throw Error('Unsupported decrypted key storage.');
    retainedSolSecret = secret;
    if (getAddress(keys.evm.address) !== request.owner) throw Error('Unlocked Hinkal payment wallet differs.');
    check();
    session = await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)), request.owner);
    check();
    const review = await reviewHinkalPrivatePayment({intent: request.intent, expectedRequest: request.expectedRequest,
      envelope: request.envelope, nullifyingKey: session.getNullifyingKey(), spendingPublicKey: session.spendingPublicKey, policy});
    check();
    const eddsaSignature = session.signVerifiedHash(BigInt(review.signedMessageHash));
    check();
    return {kind: 'drivekey-hinkal-payment-response' as const, version: request.version,
      requestId: request.requestId, deviceId: request.deviceId, owner: request.owner, fingerprint,
      keyProfile: request.keyProfile, jobId: review.jobId, signedMessageHash: review.signedMessageHash,
      signedAt: new Date().toISOString(), spendingPublicKey: session.spendingPublicKey,
      eddsaSignature, chainId: 1 as const};
  } finally { session?.dispose(); retainedSolSecret?.fill(0); }
}
