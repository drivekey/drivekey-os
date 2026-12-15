import {verifyHinkalAccount} from './hinkal-account';
import {parseHinkalPaymentRequest} from './hinkal-payment-protocol';
import {parseHinkalSwapRequest} from './hinkal-swap-protocol';
import {verifyHinkalPaymentResponse} from './hinkal-payment-response';
import {verifyHinkalSwapResponse} from './hinkal-swap-response';

async function enrolledKey(accountInput: unknown, request: {owner: string; deviceId: string}) {
  const {account} = await verifyHinkalAccount(accountInput);
  if (account.owner !== request.owner || account.deviceId !== request.deviceId) throw Error('Hinkal enrolled account belongs to another wallet.');
  return account.spendingPublicKey;
}
export async function verifyEnrolledHinkalPayment(response: unknown, requestInput: unknown, account: unknown, providerSigner: string) {
  const request = parseHinkalPaymentRequest(requestInput);
  return verifyHinkalPaymentResponse(response, request, await enrolledKey(account, request), providerSigner);
}
export async function verifyEnrolledHinkalSwap(response: unknown, requestInput: unknown, account: unknown, providerSigner: string) {
  const request = parseHinkalSwapRequest(requestInput);
  return verifyHinkalSwapResponse(response, request, await enrolledKey(account, request), providerSigner);
}
