import {Interface, ZeroAddress, getAddress, keccak256} from 'ethers';

const swapAbi = new Interface([
  'function swapTokensMultipleV3NativeToERC20(bytes32,string,string,address,uint256,(address callTo,address approveTo,address sendingAssetId,address receivingAssetId,uint256 fromAmount,bytes callData,bool requiresDeposit)[]) payable',
]);
const feeAbi = new Interface(['function forwardNativeFees((address recipient,uint256 amount)[]) payable']);
const sushiAbi = new Interface(['function snwap(address,uint256,address,address,uint256,address,bytes) payable returns(uint256)']);
const NATIVE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const same = (a: string, b: string) => getAddress(a) === getAddress(b);
function requireThat(condition: boolean, message: string): asserts condition { if (!condition) throw Error(message); }
function canonical(abi: Interface, name: string, data: string) {
  requireThat(/^0x(?:[0-9a-fA-F]{2})+$/.test(data) && data.length <= 32770, 'Invalid Hinkal route bytes.');
  const decoded = abi.decodeFunctionData(name, data);
  requireThat(abi.encodeFunctionData(name, decoded).toLowerCase() === data.toLowerCase(), 'Noncanonical Hinkal route bytes.');
  return decoded;
}

/** Addresses must come from a separately verified release policy, never learned from this calldata. */
export type HinkalLifiRoutePolicy = Readonly<{
  adapter: string; diamond: string; feeForwarder: string; feeRecipient: string;
  sushi: string; executor: string; executorSelector: string;
}>;

/**
 * Decode the native ETH -> USDC route used inside Hinkal's LifiExternalAction.
 * This checks ABI-level transfers and bounds only; it does not authenticate code
 * or claim to decode the executor's internal pool program.
 */
function inspectLifiNativeRoute(data: string, expected: {
  inputWei: bigint; minimumGrossUsdc: bigint; maximumLifiFeeBps: number;
}, policy: HinkalLifiRoutePolicy, integrators:readonly string[]) {
  requireThat(expected.inputWei > 0n && expected.minimumGrossUsdc > 0n, 'Invalid Hinkal route amounts.');
  requireThat(Number.isSafeInteger(expected.maximumLifiFeeBps) && expected.maximumLifiFeeBps >= 0 && expected.maximumLifiFeeBps <= 100,
    'Invalid LI.FI fee limit.');
  requireThat(/^0x[0-9a-fA-F]{8}$/.test(policy.executorSelector), 'Invalid executor selector policy.');
  for (const value of [policy.adapter, policy.diamond, policy.feeForwarder, policy.feeRecipient, policy.sushi, policy.executor]) {
    requireThat(getAddress(value) !== ZeroAddress, 'Zero route policy address.');
  }
  const outer = canonical(swapAbi, 'swapTokensMultipleV3NativeToERC20', data);
  // GenericSwapFacetV3 forwards this label to its completion event; it does not
  // select the receiver, fee recipient or execution target. Both observed labels
  // still require the exact same independently checked transfer structure below.
  requireThat(integrators.includes(outer[1]) && outer[2] === ZeroAddress, 'Unexpected Hinkal integrator or referrer.');
  requireThat(same(outer[3], policy.adapter), 'Swap receiver must be the Hinkal adapter.');
  requireThat(outer[4] === expected.minimumGrossUsdc, 'LI.FI minimum output differs from review.');
  const calls = outer[5];
  requireThat(calls.length === 2, 'Unsupported Hinkal LI.FI call sequence.');
  const fee = calls[0], swap = calls[1];
  requireThat(same(fee.callTo, policy.feeForwarder) && same(fee.approveTo, policy.feeForwarder) &&
    same(fee.sendingAssetId, ZeroAddress) && same(fee.receivingAssetId, ZeroAddress) &&
    fee.fromAmount === expected.inputWei && fee.requiresDeposit === true, 'Unexpected LI.FI fee call.');
  const fees = canonical(feeAbi, 'forwardNativeFees', fee.callData)[0];
  requireThat(fees.length === 1 && same(fees[0].recipient, policy.feeRecipient), 'Unexpected LI.FI fee recipient.');
  const feeWei: bigint = fees[0].amount;
  requireThat(feeWei >= 0n && feeWei < expected.inputWei && feeWei * 10000n <= expected.inputWei * BigInt(expected.maximumLifiFeeBps),
    'LI.FI fee exceeds the reviewed limit.');
  const swapWei = expected.inputWei - feeWei;
  requireThat(same(swap.callTo, policy.sushi) && same(swap.approveTo, policy.sushi) &&
    same(swap.sendingAssetId, ZeroAddress) && same(swap.receivingAssetId, USDC) &&
    swap.fromAmount === swapWei && swap.requiresDeposit === false, 'Unexpected Sushi swap call.');
  const inner = canonical(sushiAbi, 'snwap', swap.callData);
  requireThat(same(inner[0], NATIVE) && inner[1] === swapWei && same(inner[2], policy.diamond) &&
    same(inner[3], USDC) && inner[4] >= expected.minimumGrossUsdc && same(inner[5], policy.executor),
    'Sushi assets, receiver, amount, minimum or executor differs from review.');
  requireThat(inner[6].slice(0, 10).toLowerCase() === policy.executorSelector.toLowerCase(), 'Unaccepted executor function.');
  return {transactionId: String(outer[0]), integratorLabel: String(outer[1]), inputWei: expected.inputWei.toString(), lifiFeeWei: feeWei.toString(),
    swapWei: swapWei.toString(), minimumGrossUsdc: expected.minimumGrossUsdc.toString(),
    receiver: getAddress(policy.adapter), executor: getAddress(policy.executor),
    executorPayloadHash: keccak256(inner[6]), calldataHash: keccak256(data),
    executorInternalsDecoded: false as const, codeIdentityVerified: false as const,
    hinkalFeesIncluded: false as const, spendingAuthorized: false as const};
}

export function inspectHinkalLifiNativeRoute(data:string,expected:{inputWei:bigint;minimumGrossUsdc:bigint;maximumLifiFeeBps:number},policy:HinkalLifiRoutePolicy){return inspectLifiNativeRoute(data,expected,policy,['hinkal','lifi-api']);}
/** Public swaps reuse the same finite transfer decoder, with the expected wallet
 * receiver supplied by trusted request validation. No quote selects policy targets. */
export function inspectPublicLifiNativeRoute(data:string,expected:{inputWei:bigint;minimumGrossUsdc:bigint;maximumLifiFeeBps:number},policy:HinkalLifiRoutePolicy){return inspectLifiNativeRoute(data,expected,policy,['drivekey','lifi-api']);}
