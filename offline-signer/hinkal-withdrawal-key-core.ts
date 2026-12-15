// OFFLINE KEY PROCESS ONLY. Production policy cannot be supplied by imported media.
import {getAddress, getBytes} from 'ethers';
import {hinkalWithdrawalFingerprint, parseHinkalWithdrawalRequest,parseHinkalWithdrawalRequestV2} from '../core/hinkal-withdrawal-protocol';
import {reviewHinkalWithdrawal,inspectHinkalWithdrawalSelectedGross, type HinkalWithdrawalPolicy} from '../core/hinkal-withdrawal-review';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession, HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';
import {HINKAL_RELEASE_POLICY} from '../core/hinkal-release-policy';

export const HINKAL_WITHDRAWAL_SIGNING_POLICY: Readonly<HinkalWithdrawalPolicy> | null = HINKAL_RELEASE_POLICY?.payment ?? null;
export async function signHinkalWithdrawal(input: unknown, vault: unknown, password: string, approvedFingerprint: string) {
  if (!HINKAL_WITHDRAWAL_SIGNING_POLICY) throw Error('Hinkal withdrawal signing policy is not accepted for release.');
  return signHinkalWithdrawalWithPolicy(parseHinkalWithdrawalRequestV2(input), vault, password, approvedFingerprint, HINKAL_WITHDRAWAL_SIGNING_POLICY);
}
/** Policy injection is for the synthetic test harness, never from USB or UI. */
export async function signHinkalWithdrawalWithPolicy(input: unknown, vaultInput: unknown, password: string,
  approvedFingerprint: string, policy: Readonly<HinkalWithdrawalPolicy>) {
  const request = parseHinkalWithdrawalRequest(input), vault = multiVaultSchema.parse(vaultInput);
  const fingerprint = hinkalWithdrawalFingerprint(request);
  const check = () => {
    const now = Date.now();
    if (fingerprint !== approvedFingerprint || request.deviceId !== vault.public.deviceId ||
        request.owner !== getAddress(vault.public.evmAddress) || now < request.intent.createdAtMs || now >= request.intent.expiresAtMs) {
      throw Error('Hinkal withdrawal approval, wallet, device or expiry changed.');
    }
  };
  check();
  inspectHinkalWithdrawalSelectedGross({...request,policy});check();
  let retainedSolSecret: Uint8Array | undefined;
  let session: Awaited<ReturnType<typeof createHinkalSpendingSession>> | undefined;
  try {
    const keys = await unlockMultiVault(vault, password);
    const storage = Object.getOwnPropertyDescriptor(keys.sol, '_keypair')?.value;
    const secret = storage && Object.getOwnPropertyDescriptor(storage, 'secretKey')?.value;
    if (!(secret instanceof Uint8Array) || secret.byteLength !== 64) throw Error('Unsupported decrypted key storage.');
    retainedSolSecret = secret;
    if (getAddress(keys.evm.address) !== request.owner) throw Error('Unlocked Hinkal withdrawal wallet differs.');
    check();
    session = await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)), request.owner);
    check();
    const review = await reviewHinkalWithdrawal({intent: request.intent, expectedRequest: request.expectedRequest,
      envelope: request.envelope, nullifyingKey: session.getNullifyingKey(), spendingPublicKey: session.spendingPublicKey, policy});
    check();
    const eddsaSignature = session.signVerifiedHash(BigInt(review.signedMessageHash));
    check();
    return {kind: 'drivekey-hinkal-withdrawal-response' as const, version: request.version,
      requestId: request.requestId, deviceId: request.deviceId, owner: request.owner, fingerprint,
      keyProfile: request.keyProfile, jobId: review.jobId, signedMessageHash: review.signedMessageHash,
      signedAt: new Date().toISOString(), spendingPublicKey: session.spendingPublicKey,
      eddsaSignature, chainId: 1 as const};
  } finally { session?.dispose(); retainedSolSecret?.fill(0); }
}
