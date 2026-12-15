import {parseHinkalPaymentRequest,hinkalPaymentFingerprint} from './hinkal-payment-protocol';
import {parseHinkalSwapRequest,hinkalSwapFingerprint} from './hinkal-swap-protocol';
import {parseHinkalWithdrawalRequest,hinkalWithdrawalFingerprint} from './hinkal-withdrawal-protocol';
export function parseHinkalLocalProofRequest(input:unknown){const kind=(input as {kind?:unknown})?.kind;return kind==='drivekey-hinkal-payment'?parseHinkalPaymentRequest(input):kind==='drivekey-hinkal-withdrawal'?parseHinkalWithdrawalRequest(input):parseHinkalSwapRequest(input);}
export function hinkalLocalProofFingerprint(input:unknown){const request=parseHinkalLocalProofRequest(input);return request.kind==='drivekey-hinkal-payment'?hinkalPaymentFingerprint(request):request.kind==='drivekey-hinkal-withdrawal'?hinkalWithdrawalFingerprint(request):hinkalSwapFingerprint(request);}
