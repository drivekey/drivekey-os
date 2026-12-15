import {formatUnits, getAddress, ZeroAddress} from 'ethers';
import {z} from 'zod';
import {hinkalExpectedRequestSchema, verifyHinkalEvmPreparedWitness} from './hinkal-prepared-witness';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {hinkalGrossInputUnitsSchema,inspectHinkalSelectedGross,hinkalSelectedGrossReview} from './hinkal-selected-gross';

export const HINKAL_PAYMENT_USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const amount = z.string().regex(/^(0|[1-9][0-9]{0,38})$/);
export const hinkalPaymentIntentSchema = z.object({
  kind: z.literal('hinkal-private-payment-review'), version: z.literal(1), chainId: z.literal(1),
  token: z.enum([ZeroAddress, HINKAL_PAYMENT_USDC]), recipientInfo: z.string().min(1).max(512),
  recipientAmount: amount.refine(x => BigInt(x) > 0n), maximumTotalDebit: amount, maximumTotalFee: amount,
  createdAtMs: z.number().int().safe().nonnegative(), expiresAtMs: z.number().int().safe().nonnegative(),
}).strict();
export const hinkalPaymentIntentV1Schema=hinkalPaymentIntentSchema;
export const hinkalPaymentIntentV2Schema=hinkalPaymentIntentSchema.extend({version:z.literal(2),maximumGrossSelectedInputUnits:hinkalGrossInputUnitsSchema}).strict();
export const hinkalPaymentIntentAnySchema=z.discriminatedUnion('version',[hinkalPaymentIntentV1Schema,hinkalPaymentIntentV2Schema]);
export type HinkalPaymentPolicy = {
  enclaveSigner: string; hinkalContract: string; allowedRelays: readonly string[];
};

export async function inspectHinkalPaymentTerms(args: {intent: unknown; expectedRequest: unknown; policy: HinkalPaymentPolicy; nowMs?: number}) {
  const intent = hinkalPaymentIntentAnySchema.parse(args.intent), now = args.nowMs ?? Date.now();
  if (!Number.isSafeInteger(now) || now < intent.createdAtMs || now >= intent.expiresAtMs ||
      intent.expiresAtMs <= intent.createdAtMs || intent.expiresAtMs - intent.createdAtMs > 600000) {
    throw Error('Hinkal payment approval window is invalid or expired.');
  }
  await parseHinkalPrivateRecipient(intent.recipientInfo);
  const r = hinkalExpectedRequestSchema.parse(args.expectedRequest), totalFee = BigInt(r.feeStructure.flatFee), recipientAmount = BigInt(intent.recipientAmount);
  const totalDebit = recipientAmount + totalFee;
  if (r.chainId !== '1' || getAddress(r.hinkalAddress) !== getAddress(args.policy.hinkalContract) ||
      r.erc20Addresses.length !== 1 || getAddress(r.erc20Addresses[0]) !== intent.token ||
      getAddress(r.feeStructure.feeToken) !== intent.token || r.feeStructure.variableRate !== '0' ||
      r.externalActionId !== '' || r.externalActionMetadata !== '0x00' ||
      getAddress(r.externalAddress) !== getAddress(r.relay) || getAddress(r.relay) === ZeroAddress ||
      !args.policy.allowedRelays.some(x => getAddress(x) === getAddress(r.relay)) ||
      r.onChainCreation.length !== 1 || r.onChainCreation[0] !== false || r.selfOutputAmounts !== null ||
      r.recipientAddress?.length !== 1 || r.recipientAddress[0] !== intent.recipientInfo ||
      r.recipientAmounts?.length !== 1 || r.recipientAmounts[0].length !== 1 || r.recipientAmounts[0][0] !== intent.recipientAmount ||
      r.amountChanges.length !== 1 || BigInt(r.amountChanges[0]) !== -totalDebit ||
      r.slippageValues.length !== 1 || BigInt(r.slippageValues[0]) !== -totalFee) {
    throw Error('Hinkal payment recipient, asset, fee or action differs from the approved payment.');
  }
  if (totalFee > BigInt(intent.maximumTotalFee) || totalDebit > BigInt(intent.maximumTotalDebit)) {
    throw Error('Hinkal payment exceeds the approved fee or total debit.');
  }
  return {intent, request: r, totalFee, recipientAmount, totalDebit};
}
/** Provider-attested selection only; ownership remains a separate key review. */
export async function inspectHinkalPaymentSelectedGross(args:Parameters<typeof inspectHinkalPaymentTerms>[0]&{envelope:string}){
  const terms=await inspectHinkalPaymentTerms(args),{inspectHinkalSupportedEnvelope}=await import('./hinkal-supported-envelope');
  const prepared=inspectHinkalSupportedEnvelope('payment',{...args,acceptedEnclaveSigner:args.policy.enclaveSigner}).response;
  return{terms,prepared,gross:inspectHinkalSelectedGross(prepared,0,terms.totalDebit,terms.intent)};
}

/** Same-asset fee payment: ETH or USDC to one Hinkal private recipient.
 * The prepared fee is an exact total; SDK transfer preparation folds its
 * variable charge into flatFee and sets variableRate to zero.
 */
export async function reviewHinkalPrivatePayment(args: {
  intent: unknown; expectedRequest: unknown; envelope: string;
  nullifyingKey: bigint; spendingPublicKey: [string, string];
  policy: HinkalPaymentPolicy; nowMs?: number;
}) {
  const {intent, request: r, totalFee, recipientAmount, totalDebit} = await inspectHinkalPaymentTerms(args);
  const {inspectHinkalSupportedEnvelope}=await import('./hinkal-supported-envelope');
  const prepared=inspectHinkalSupportedEnvelope('payment',{...args,acceptedEnclaveSigner:args.policy.enclaveSigner}).response;
  const witness = await verifyHinkalEvmPreparedWitness({...args, acceptedEnclaveSigner: args.policy.enclaveSigner});
  const {verifyHinkalPreparedOwnedOutputs}=await import('./hinkal-owned-change-ciphertext');
  const ownOutputs=await verifyHinkalPreparedOwnedOutputs({request:r,prepared,nullifyingKey:args.nullifyingKey,spendingPublicKey:args.spendingPublicKey});
  const gross=inspectHinkalSelectedGross(prepared,0,totalDebit,intent);
  const finishNow = args.nowMs ?? Date.now();
  if (finishNow >= intent.expiresAtMs || BigInt(witness.outputTimestamp) > BigInt(Math.floor(finishNow / 1000))) {
    throw Error('Hinkal payment approval expired or provider timestamp is in the future.');
  }
  const decimals = intent.token === ZeroAddress ? 18 : 6;
  return {...hinkalSelectedGrossReview(gross,intent.version,decimals,intent.token===ZeroAddress?'ETH':'USDC'),title: 'Hinkal private payment', chainId: 1, asset: intent.token === ZeroAddress ? 'ETH' : 'USDC',
    token: intent.token, recipientInfo: intent.recipientInfo,
    recipientAmount: formatUnits(recipientAmount, decimals), totalFee: formatUnits(totalFee, decimals),
    totalDebit: formatUnits(totalDebit, decimals), relay: r.relay, hinkalContract: r.hinkalAddress,
    localApprovalExpiresAt: new Date(intent.expiresAtMs).toISOString(),
    signedMessageHash: witness.signedMessageHash, payloadDigest: witness.payloadDigest, jobId: witness.jobId,
    recipientCommitmentVerified: true as const, recipientControlVerified: ownOutputs.ownRecipientOutputsAuthenticated>0,
    ciphertextDecryptabilityVerified: ownOutputs.ownRecipientOutputsAuthenticated>0, ownedChangeCiphertextsVerified:true as const,settlementVerified: false as const,
    spendingAuthorized: false as const};
}

