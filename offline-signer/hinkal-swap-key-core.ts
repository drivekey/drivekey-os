// OFFLINE KEY PROCESS ONLY. The production worker selects its policy; request files cannot install one.
import {getAddress, getBytes} from 'ethers';
import {hinkalSwapFingerprint, parseHinkalSwapRequest,parseHinkalSwapRequestV2} from '../core/hinkal-swap-protocol';
import type {HinkalSwapPolicy} from '../core/hinkal-swap-review';
import {reviewHinkalPrivateSwap,inspectHinkalPrivateSwapSelectedGross} from '../core/hinkal-private-swap-review';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession, HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';
import {HINKAL_RELEASE_POLICY} from '../core/hinkal-release-policy';

// Source/deployment observations are not a release-policy installation.
export const HINKAL_SWAP_SIGNING_POLICY: Readonly<HinkalSwapPolicy> | null = HINKAL_RELEASE_POLICY?.swap ?? null;

export async function signHinkalSwap(input: unknown, vault: unknown, password: string, approvedFingerprint: string) {
  if (!HINKAL_SWAP_SIGNING_POLICY) throw Error('Hinkal signing policy is not accepted for release.');
  const request = parseHinkalSwapRequestV2(input);
  // Enforce at the independent production key entry, before vault unlock.
  // Preview and synthetic WithPolicy consumers cannot install this authority.
  if (request.expectedRequest.feeStructure.variableRate !== '0') throw Error('Private swap signing requires zero output-dependent fees.');
  return signHinkalSwapWithPolicy(request, vault, password, approvedFingerprint, HINKAL_SWAP_SIGNING_POLICY);
}

/** Explicit policy injection for the isolated synthetic acceptance harness, never decoded from media. */
export async function signHinkalSwapWithPolicy(input: unknown, vaultInput: unknown, password: string,
  approvedFingerprint: string, policy: Readonly<HinkalSwapPolicy>) {
  const request = parseHinkalSwapRequest(input), vault = multiVaultSchema.parse(vaultInput);
  const fingerprint = hinkalSwapFingerprint(request);
  const check = () => {
    const now = Date.now();
    if (fingerprint !== approvedFingerprint || request.deviceId !== vault.public.deviceId ||
        getAddress(request.owner) !== getAddress(vault.public.evmAddress) || now < request.intent.createdAtMs || now >= request.intent.expiresAtMs) {
      throw Error('Hinkal approval, wallet, device or expiry changed.');
    }
  };
  check();
  inspectHinkalPrivateSwapSelectedGross({...request,policy});check();
  let retainedSolSecret: Uint8Array | undefined;
  let session: Awaited<ReturnType<typeof createHinkalSpendingSession>> | undefined;
  try {
    const keys = await unlockMultiVault(vault, password);
    const storage = Object.getOwnPropertyDescriptor(keys.sol, '_keypair')?.value;
    const secret = storage && Object.getOwnPropertyDescriptor(storage, 'secretKey')?.value;
    if (!(secret instanceof Uint8Array) || secret.byteLength !== 64) throw Error('Unsupported decrypted key storage.');
    retainedSolSecret = secret;
    if (getAddress(keys.evm.address) !== request.owner) throw Error('Unlocked Hinkal wallet differs.');
    check();
    session = await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)), request.owner);
    check();
    const review = await reviewHinkalPrivateSwap({intent: request.intent, expectedRequest: request.expectedRequest,
      envelope: request.envelope, nullifyingKey: session.getNullifyingKey(), spendingPublicKey: session.spendingPublicKey, policy});
    check();
    const eddsaSignature = session.signVerifiedHash(BigInt(review.signedMessageHash));
    check();
    return {kind: 'drivekey-hinkal-swap-response' as const, version: request.version,
      requestId: request.requestId, deviceId: request.deviceId, owner: request.owner, fingerprint,
      keyProfile: request.keyProfile, jobId: review.jobId, signedMessageHash: review.signedMessageHash,
      signedAt: new Date().toISOString(), spendingPublicKey: session.spendingPublicKey,
      eddsaSignature, chainId: 1 as const};
  } finally { session?.dispose(); retainedSolSecret?.fill(0); }
}
