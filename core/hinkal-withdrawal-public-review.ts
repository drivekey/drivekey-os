import {formatUnits, ZeroAddress} from 'ethers';
import {parseHinkalWithdrawalRequest, hinkalWithdrawalFingerprint} from './hinkal-withdrawal-protocol';
import {inspectHinkalWithdrawalSelectedGross, type HinkalWithdrawalPolicy} from './hinkal-withdrawal-review';
import {hinkalSelectedGrossReview} from './hinkal-selected-gross';

/** Public review never unlocks a wallet. Ownership is checked in the key process. */
export function reviewHinkalWithdrawalPublicTerms(input: unknown, policy: HinkalWithdrawalPolicy, nowMs = Date.now()) {
  const request = parseHinkalWithdrawalRequest(input);
  const {terms,prepared,gross}=inspectHinkalWithdrawalSelectedGross({...request,policy,nowMs});
  if (BigInt(prepared.outTimeStamp) > BigInt(Math.floor(nowMs / 1000))) throw Error('Withdrawal provider timestamp is in the future.');
  const decimals = request.intent.token === ZeroAddress ? 18 : 6, asset = decimals === 18 ? 'ETH' : 'USDC';
  return {...hinkalSelectedGrossReview(gross,request.version,decimals,asset),action: 'hinkal-withdrawal', reviewStage: 'public-terms', fingerprint: hinkalWithdrawalFingerprint(request),
    owner: request.owner, chainId: 1, asset, recipient: request.intent.recipient,
    recipientAmount: formatUnits(terms.delivered, decimals) + ' ' + asset,
    totalDebit: formatUnits(terms.gross, decimals) + ' ' + asset,
    totalFee: formatUnits(terms.totalFee, decimals) + ' ' + asset,
    contract: terms.request.hinkalAddress, relay: terms.request.relay,
    expiresAt: new Date(request.intent.expiresAtMs).toISOString(), providerSignatureVerified: true,
    noteOwnershipVerified: false, signatureCreated: false};
}
