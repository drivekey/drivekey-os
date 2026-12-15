import {formatUnits, getAddress, ZeroAddress} from 'ethers';
import {z} from 'zod';
import {assertOfflineEnvironment} from './environment';
import {readBoundedExchangeBytes} from './exchange-bytes';
import {parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {parseIsolatedHinkalSwap} from './hinkal-swap-isolation';
import {parseIsolatedHinkalPayment} from './hinkal-payment-isolation';
import {hinkalSwapFingerprint} from '../core/hinkal-swap-protocol';
import {hinkalPaymentFingerprint} from '../core/hinkal-payment-protocol';

export const HINKAL_EXCHANGE_FILES = Object.freeze({
  swap: {request: 'unsigned-hinkal-swap.json', response: 'signed-hinkal-swap.json'},
  payment: {request: 'unsigned-hinkal-payment.json', response: 'signed-hinkal-payment.json'},
});
const command = z.object({scope: z.enum(['hinkal-swap', 'hinkal-payment']), action: z.literal('inspect')}).strict();

/** Public preview only. Does not grant consent or unlock a wallet. */
export async function hinkalPreviewOfflineAction(input: unknown, directory: string) {
  const c = command.parse(input); await assertOfflineEnvironment();
  const payment = c.scope === 'hinkal-payment', files = payment ? HINKAL_EXCHANGE_FILES.payment : HINKAL_EXCHANGE_FILES.swap;
  const bytes = await readBoundedExchangeBytes(directory, files.request);
  const request = payment
    ? await parseIsolatedHinkalPayment('/opt/drivekey/node/bin/node', '/opt/drivekey/drivekey-hinkal-payment-public-parser.cjs', bytes)
    : await parseIsolatedHinkalSwap('/opt/drivekey/node/bin/node', '/opt/drivekey/drivekey-hinkal-swap-public-parser.cjs', bytes);
  const vaultBytes = await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json');
  const vault = await parseHinkalEncryptedVaultBytes('/opt/drivekey/node/bin/node', '/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs', vaultBytes);
  if (request.deviceId !== vault.public.deviceId || request.owner !== getAddress(vault.public.evmAddress)) {
    throw Error('Request belongs to another vault.');
  }
  if (!bytes.equals(await readBoundedExchangeBytes(directory, files.request)) ||
      !vaultBytes.equals(await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json'))) {
    throw Error('Request changed during preview.');
  }
  const now = Date.now(), expires = request.intent.expiresAtMs;
  const expired = now < request.intent.createdAtMs || now >= expires;
  const inputDecimals=request.kind==='drivekey-hinkal-payment'?(request.intent.token===ZeroAddress?18:6):request.intent.kind==='hinkal-usdc-eth-swap-review'?6:18;
  const inputAsset=inputDecimals===18?'ETH':'USDC';
  const common = {action: c.scope, requestVersion:request.version, requestId: request.requestId, owner: request.owner, chainId: 1,
    maximumGrossSelectedInput:request.intent.version===2?formatUnits(request.intent.maximumGrossSelectedInputUnits,inputDecimals)+' '+inputAsset:'Not present (legacy v1)',
    grossReview:'Unverified selected-note ceiling; no approval',
    requestFile: files.request, approvalExpiresAt: new Date(expires).toISOString(),
    verification: 'Unverified request preview; no signing approval',
    providerTrust: 'Not accepted for this release', contract: request.expectedRequest.hinkalAddress,
    relay: request.expectedRequest.relay};
  let review: Record<string, unknown>;
  if (request.kind === 'drivekey-hinkal-payment') {
    const decimals = request.intent.token === ZeroAddress ? 18 : 6, symbol = decimals === 18 ? 'ETH' : 'USDC';
    review = {...common, fingerprint: hinkalPaymentFingerprint(request), asset: symbol,
      recipient: request.intent.recipientInfo, requestedRecipientAmount: formatUnits(request.intent.recipientAmount, decimals) + ' ' + symbol,
      maximumTotalDebit: formatUnits(request.intent.maximumTotalDebit, decimals) + ' ' + symbol,
      maximumTotalFee: formatUnits(request.intent.maximumTotalFee, decimals) + ' ' + symbol};
  } else if(request.intent.kind==='hinkal-usdc-eth-swap-review'){
    review={...common,fingerprint:hinkalSwapFingerprint(request),pair:'USDC → ETH',
      maximumTotalDebit:formatUnits(request.intent.maximumDebitUsdc,6)+' USDC',maximumFlatFee:formatUnits(request.intent.maximumFlatFeeUsdc,6)+' USDC',
      minimumGrossOutput:formatUnits(request.intent.minimumGrossEthWei,18)+' ETH',minimumNetOutput:formatUnits(request.intent.minimumNetEthWei,18)+' ETH'};
  } else {
    review = {...common, fingerprint: hinkalSwapFingerprint(request), pair: 'ETH → USDC',
      maximumTotalDebit: formatUnits(request.intent.maximumDebitWei, 18) + ' ETH',
      maximumFlatFee: formatUnits(request.intent.maximumFlatFeeWei, 18) + ' ETH',
      minimumGrossOutput: formatUnits(request.intent.minimumGrossUsdc, 6) + ' USDC',
      minimumNetOutput: formatUnits(request.intent.minimumNetUsdc, 6) + ' USDC'};
  }
  return {inspection: {state: expired ? 'expired' : 'blocked', canSign: false, review,
    message: expired ? 'This Hinkal request is outside its approval window. No signing is available.' :
      'Hinkal request preview only. Provider and contract trust have not been accepted for release; no signing is available.'}};
}
