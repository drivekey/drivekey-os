import {formatUnits} from 'ethers';
import {parseHinkalPaymentRequest, hinkalPaymentFingerprint} from './hinkal-payment-protocol';
import {parseHinkalSwapRequest, hinkalSwapFingerprint} from './hinkal-swap-protocol';
import {inspectHinkalPaymentSelectedGross} from './hinkal-payment-review';
import {checkHinkalSwapTime} from './hinkal-swap-review';
import {inspectHinkalPrivateSwapSelectedGross} from './hinkal-private-swap-review';
import type {HinkalReleasePolicy} from './hinkal-release-policy';
import {reviewHinkalWithdrawalPublicTerms} from './hinkal-withdrawal-public-review';
import {hinkalSelectedGrossReview} from './hinkal-selected-gross';

/** Public terms only. The key worker independently reconstructs note ownership
 * and the complete spending hash after approval and before signature creation.
 */
export async function reviewHinkalPublicTerms(kind: 'payment' | 'swap' | 'withdrawal', input: unknown, policy: HinkalReleasePolicy, nowMs = Date.now()) {
  if (kind === 'withdrawal') return reviewHinkalWithdrawalPublicTerms(input, policy.payment, nowMs);
  if (kind === 'payment') {
    const request = parseHinkalPaymentRequest(input), selected = policy.payment;
    const {terms,prepared,gross}=await inspectHinkalPaymentSelectedGross({...request,policy:selected,nowMs});
    if (BigInt(prepared.outTimeStamp) > BigInt(Math.floor(nowMs / 1000))) throw Error('Hinkal provider timestamp is in the future.');
    const decimals = request.intent.token === '0x0000000000000000000000000000000000000000' ? 18 : 6;
    const asset = decimals === 18 ? 'ETH' : 'USDC';
    return {...hinkalSelectedGrossReview(gross,request.version,decimals,asset),action: 'hinkal-payment', reviewStage: 'public-terms', fingerprint: hinkalPaymentFingerprint(request),
      owner: request.owner, chainId: 1, asset, recipient: request.intent.recipientInfo,
      recipientAmount: formatUnits(terms.recipientAmount, decimals) + ' ' + asset,
      totalFee: formatUnits(terms.totalFee, decimals) + ' ' + asset, totalDebit: formatUnits(terms.totalDebit, decimals) + ' ' + asset,
      contract: terms.request.hinkalAddress, relay: terms.request.relay,
      expiresAt: new Date(request.intent.expiresAtMs).toISOString(), providerSignatureVerified: true,
      noteOwnershipVerified: false, signatureCreated: false};
  }
  const request = parseHinkalSwapRequest(input), selected = policy.swap;
  const {terms,prepared,gross}=inspectHinkalPrivateSwapSelectedGross({...request,policy:selected,nowMs});
  const timing = checkHinkalSwapTime(prepared.outTimeStamp, nowMs);
  const expires = Math.min(request.intent.expiresAtMs, (Number(timing.lastValidSecond) + 1) * 1000);
  return {...hinkalSelectedGrossReview(gross,request.version,terms.inputDecimals,terms.inputAsset),action: 'hinkal-swap', reviewStage: 'public-terms', fingerprint: hinkalSwapFingerprint(request), owner: request.owner,
    chainId: 1, inputDebit: formatUnits(terms.debit, terms.inputDecimals) + ' '+terms.inputAsset, relayFee: formatUnits(terms.flat, terms.inputDecimals) + ' '+terms.inputAsset,
    lifiFee: formatUnits(terms.lifiFeeInputUnits, terms.inputDecimals) + ' '+terms.inputAsset, minimumGrossOutput: formatUnits(terms.output.gross, terms.outputDecimals) + ' '+terms.outputAsset,
    minimumNetOutput: formatUnits(terms.signedMinimum, terms.outputDecimals) + ' '+terms.outputAsset, variableFeeBps: terms.request.feeStructure.variableRate,
    contract: terms.request.hinkalAddress, relay: terms.request.relay,
    destination: 'Private Hinkal note for this wallet', expiresAt: new Date(expires).toISOString(),
    providerSignatureVerified: true, noteOwnershipVerified: false, signatureCreated: false};
}
