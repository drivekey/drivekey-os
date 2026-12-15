import {hinkalPaymentFingerprint, hinkalPaymentResponseSchema, parseHinkalPaymentRequest} from './hinkal-payment-protocol';
import {verifyHinkalReturnedSignature} from './hinkal-returned-signature';

export async function verifyHinkalPaymentResponse(input: unknown, requestInput: unknown,
  enrolledSpendingPublicKey: readonly [string, string], acceptedProviderSigner: string, nowMs = Date.now()) {
  const request = parseHinkalPaymentRequest(requestInput), response = hinkalPaymentResponseSchema.parse(input);
  return verifyHinkalReturnedSignature(response, request, hinkalPaymentFingerprint(request),
    enrolledSpendingPublicKey, acceptedProviderSigner, nowMs);
}
