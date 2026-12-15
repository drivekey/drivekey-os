import {parseHinkalPaymentRequest, hinkalPaymentResponseSchema, hinkalPaymentFingerprint} from './hinkal-payment-protocol';
import {parseHinkalSwapRequest, hinkalSwapResponseSchema, hinkalSwapFingerprint} from './hinkal-swap-protocol';
import {parseHinkalWithdrawalRequest, hinkalWithdrawalResponseSchema, hinkalWithdrawalFingerprint} from './hinkal-withdrawal-protocol';
import type {HinkalReleasePolicy} from './hinkal-release-policy';

export type HinkalOperationKind = 'payment' | 'swap' | 'withdrawal';
export function parseHinkalOperationRequest(kind: HinkalOperationKind, input: unknown) {
  if (kind === 'payment') return parseHinkalPaymentRequest(input);
  if (kind === 'swap') return parseHinkalSwapRequest(input);
  if (kind === 'withdrawal') return parseHinkalWithdrawalRequest(input);
  throw Error('Unsupported Hinkal operation kind.');
}
export function parseHinkalOperationResponse(kind: HinkalOperationKind, input: unknown) {
  if (kind === 'payment') return hinkalPaymentResponseSchema.parse(input);
  if (kind === 'swap') return hinkalSwapResponseSchema.parse(input);
  if (kind === 'withdrawal') return hinkalWithdrawalResponseSchema.parse(input);
  throw Error('Unsupported Hinkal operation kind.');
}
export function hinkalOperationFingerprint(kind: HinkalOperationKind, input: unknown) {
  if (kind === 'payment') return hinkalPaymentFingerprint(input);
  if (kind === 'swap') return hinkalSwapFingerprint(input);
  if (kind === 'withdrawal') return hinkalWithdrawalFingerprint(input);
  throw Error('Unsupported Hinkal operation kind.');
}
export const hinkalOperationPolicy = (policy: HinkalReleasePolicy, kind: HinkalOperationKind) => kind === 'swap' ? policy.swap : policy.payment;
