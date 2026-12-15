import {hinkalSwapFingerprint, hinkalSwapResponseSchema, parseHinkalSwapRequest} from './hinkal-swap-protocol';
import {verifyHinkalReturnedSignature} from './hinkal-returned-signature';

/** Requires a spending public key enrolled independently of the USB response. */
export async function verifyHinkalSwapResponse(input: unknown, requestInput: unknown,
  enrolledSpendingPublicKey: readonly [string, string], acceptedProviderSigner: string, nowMs = Date.now()) {
  const request = parseHinkalSwapRequest(requestInput), response = hinkalSwapResponseSchema.parse(input);
  return verifyHinkalReturnedSignature(response, request, hinkalSwapFingerprint(request),
    enrolledSpendingPublicKey, acceptedProviderSigner, nowMs);
}
