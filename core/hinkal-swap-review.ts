import {formatUnits, getAddress, ZeroAddress} from 'ethers';
import {z} from 'zod';
import {hinkalExpectedRequestSchema, verifyHinkalEvmPreparedWitness} from './hinkal-prepared-witness';
import {inspectHinkalLifiNativeRoute, type HinkalLifiRoutePolicy} from './hinkal-lifi-route';
import {hinkalGrossInputUnitsSchema,inspectHinkalSelectedGross,hinkalSelectedGrossReview} from './hinkal-selected-gross';

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const quantity = z.string().regex(/^(0|[1-9][0-9]{0,38})$/);
export const hinkalSwapIntentSchema = z.object({
  kind: z.literal('hinkal-eth-usdc-swap-review'), version: z.literal(1), chainId: z.literal(1),
  maximumDebitWei: quantity, maximumFlatFeeWei: quantity, minimumGrossUsdc: quantity, minimumNetUsdc: quantity,
  createdAtMs: z.number().int().safe().nonnegative(), expiresAtMs: z.number().int().safe().nonnegative(),
}).strict();
export const hinkalSwapIntentV1Schema=hinkalSwapIntentSchema;
export const hinkalSwapIntentV2Schema=hinkalSwapIntentSchema.extend({version:z.literal(2),maximumGrossSelectedInputUnits:hinkalGrossInputUnitsSchema}).strict();
export const hinkalSwapIntentAnySchema=z.discriminatedUnion('version',[hinkalSwapIntentV1Schema,hinkalSwapIntentV2Schema]);
const intentSchema = hinkalSwapIntentAnySchema;
export type HinkalSwapReviewIntent = z.infer<typeof intentSchema>;
export type HinkalSwapPolicy = {
  enclaveSigner: string; hinkalContract: string; route: HinkalLifiRoutePolicy; maximumVariableFeeBps: number;
  allowedRelays?: readonly string[];
};

/** Source-matched ExternalActionSwap uses ceil(gross * rate / 10000), then output-token flat fee. */
export function hinkalSwapOutput(gross: bigint, variableRateBps: bigint, outputFlatFee = 0n) {
  if (gross <= 0n || variableRateBps < 0n || variableRateBps > 10000n || outputFlatFee < 0n) throw Error('Invalid Hinkal fee inputs.');
  const variableFee = gross - gross * (10000n - variableRateBps) / 10000n;
  const net = gross - variableFee - outputFlatFee;
  if (net <= 0n) throw Error('Hinkal fees consume the entire output.');
  return {gross, variableFee, outputFlatFee, net};
}

/** EVM block timestamps are seconds; the contract permits equality at timestamp + 600. */
export function checkHinkalSwapTime(outputTimestamp: string, nowMs: number) {
  if (!/^[1-9][0-9]{0,11}$/.test(outputTimestamp) || !Number.isSafeInteger(nowMs) || nowMs < 0) throw Error('Invalid Hinkal clock.');
  const timestamp = BigInt(outputTimestamp), now = BigInt(Math.floor(nowMs / 1000));
  if (timestamp > now) throw Error('Hinkal output timestamp is in the future.');
  const lastValidSecond = timestamp + 600n;
  if (now > lastValidSecond) throw Error('Hinkal contract swap window has expired.');
  return {lastValidSecond: lastValidSecond.toString(), secondsRemaining: (lastValidSecond - now).toString()};
}

export function inspectHinkalSwapTerms(args: {intent: unknown; expectedRequest: unknown; policy: HinkalSwapPolicy; nowMs?: number}) {
  const intent = intentSchema.parse(args.intent), now = args.nowMs ?? Date.now();
  if (!Number.isSafeInteger(now) || now < intent.createdAtMs || now >= intent.expiresAtMs ||
      intent.expiresAtMs <= intent.createdAtMs || intent.expiresAtMs - intent.createdAtMs > 600000) {
    throw Error('Hinkal local review window is invalid or expired.');
  }
  const r = hinkalExpectedRequestSchema.parse(args.expectedRequest);
  if (r.chainId !== '1' || getAddress(r.hinkalAddress) !== getAddress(args.policy.hinkalContract) ||
      r.erc20Addresses.length !== 2 || r.amountChanges.length !== 2 || r.slippageValues.length !== 2 || r.onChainCreation.length !== 2 || getAddress(r.erc20Addresses[0]) !== ZeroAddress ||
      getAddress(r.erc20Addresses[1]) !== USDC || r.externalActionId !== 'Lifi' ||
      getAddress(r.externalAddress) !== getAddress(args.policy.route.adapter) ||
      r.onChainCreation[0] !== false || r.onChainCreation[1] !== true || r.amountChanges[1] !== '0' ||
      r.recipientAddress !== null || r.recipientAmounts !== null || r.selfOutputAmounts !== null) {
    throw Error('Hinkal request is not the reviewed private ETH to USDC swap.');
  }
  if (!Number.isSafeInteger(args.policy.maximumVariableFeeBps) || args.policy.maximumVariableFeeBps < 0 ||
      args.policy.maximumVariableFeeBps > 10000 || BigInt(r.feeStructure.variableRate) > BigInt(args.policy.maximumVariableFeeBps)) {
    throw Error('Hinkal variable fee exceeds policy.');
  }
  // This first route pays the relay's flat fee in ETH; output-token fee support needs its own intent cap.
  if (getAddress(r.feeStructure.feeToken) !== ZeroAddress) throw Error('Hinkal flat fee must use the reviewed ETH fee token.');
  const debit = -BigInt(r.amountChanges[0]), flat = BigInt(r.feeStructure.flatFee);
  if (debit <= flat || debit > BigInt(intent.maximumDebitWei) || flat > BigInt(intent.maximumFlatFeeWei) ||
      BigInt(r.slippageValues[0]) !== -debit) throw Error('Hinkal input debit or flat fee differs from review.');
  const route = inspectHinkalLifiNativeRoute(r.externalActionMetadata,
    {inputWei: debit - flat, minimumGrossUsdc: BigInt(intent.minimumGrossUsdc), maximumLifiFeeBps: 25}, args.policy.route);
  const output = hinkalSwapOutput(BigInt(intent.minimumGrossUsdc), BigInt(r.feeStructure.variableRate));
  const signedMinimum = BigInt(r.slippageValues[1]);
  if (signedMinimum <= 0n || signedMinimum < BigInt(intent.minimumNetUsdc) || output.net < signedMinimum) {
    throw Error('Hinkal net minimum is not protected by both the route and signed balance bound.');
  }
  return {intent, request: r, debit, flat, route, output, signedMinimum};
}

export async function reviewHinkalEthUsdcSwap(args: {
  intent: unknown;
  expectedRequest: unknown;
  envelope: string;
  nullifyingKey: bigint;
  spendingPublicKey: [string, string];
  policy: HinkalSwapPolicy;
  nowMs?: number;
}) {
  const {intent, request: r, debit, flat, route, output, signedMinimum} = inspectHinkalSwapTerms(args);
  const {inspectHinkalSupportedEnvelope}=await import('./hinkal-supported-envelope');
  const prepared=inspectHinkalSupportedEnvelope('swap',{...args,acceptedEnclaveSigner:args.policy.enclaveSigner}).response;
  const witness = await verifyHinkalEvmPreparedWitness({...args, acceptedEnclaveSigner: args.policy.enclaveSigner});
  const finishNow = args.nowMs ?? Date.now();
  if (finishNow >= intent.expiresAtMs) throw Error('Hinkal review expired during verification.');
  const timing = checkHinkalSwapTime(witness.outputTimestamp, finishNow);
  const {verifyHinkalOwnedOutputCiphertext}=await import('./hinkal-owned-output-ciphertext');
  await verifyHinkalOwnedOutputCiphertext({encrypted:prepared.onChainEncryptedOutput,H0:[prepared.h0Ax,prepared.h0Ay],H1:[prepared.outH1Ax,prepared.outH1Ay],nullifyingKey:args.nullifyingKey,spendingPublicKey:args.spendingPublicKey});
  const {verifyHinkalPreparedOwnedOutputs}=await import('./hinkal-owned-change-ciphertext');
  await verifyHinkalPreparedOwnedOutputs({request:r,prepared,nullifyingKey:args.nullifyingKey,spendingPublicKey:args.spendingPublicKey});
  const gross=inspectHinkalSelectedGross(prepared,0,debit,intent);
  if((args.nowMs??Date.now())>=intent.expiresAtMs)throw Error('Hinkal review expired during ciphertext verification.');
  return {
    ...hinkalSelectedGrossReview(gross,intent.version,18,'ETH'),
    title: 'Hinkal private ETH to USDC swap', chainId: 1,
    maximumDebitETH: formatUnits(debit, 18), relayFeeETH: formatUnits(flat, 18),
    lifiFeeETH: formatUnits(route.lifiFeeWei, 18), minimumGrossUSDC: formatUnits(output.gross, 6),
    hinkalFeeAtMinimumUSDC: formatUnits(output.variableFee, 6), minimumNetUSDC: formatUnits(signedMinimum, 6),
    hinkalVariableFeeBps: r.feeStructure.variableRate, relay: r.relay, hinkalContract: r.hinkalAddress,
    adapter: r.externalAddress, destination: 'On-chain Hinkal note bound to this local spending identity',
    contractLastValidSecond: timing.lastValidSecond, contractBoundaryInclusive: true as const,
    localApprovalExpiresAt: new Date(intent.expiresAtMs).toISOString(),
    signedMessageHash: witness.signedMessageHash, payloadDigest: witness.payloadDigest, jobId: witness.jobId,
    route, codeIdentityVerified: false as const, spendingAuthorized: false as const,
  };
}

