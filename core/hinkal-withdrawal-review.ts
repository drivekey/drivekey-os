import {z} from 'zod';
import {ZeroAddress,getAddress,formatUnits} from 'ethers';
import {HINKAL_PAYMENT_USDC,type HinkalPaymentPolicy} from './hinkal-payment-review';
import {hinkalExpectedRequestSchema,verifyHinkalEvmPreparedWitness,inspectHinkalPreparedEnvelope} from './hinkal-prepared-witness';
import {hinkalGrossInputUnitsSchema,inspectHinkalSelectedGross,hinkalSelectedGrossReview} from './hinkal-selected-gross';
const units=z.string().regex(/^(0|[1-9][0-9]{0,38})$/),positive=units.refine(x=>BigInt(x)>0n);
export const hinkalWithdrawalIntentSchema=z.object({kind:z.literal('hinkal-private-withdrawal-review'),version:z.literal(1),chainId:z.literal(1),
 token:z.enum([ZeroAddress,HINKAL_PAYMENT_USDC]),recipient:z.string().transform(getAddress),recipientAmount:positive,maximumTotalDebit:positive,maximumTotalFee:positive,maximumFlatFee:positive,
 createdAtMs:z.number().safe().int().nonnegative(),expiresAtMs:z.number().safe().int().nonnegative()}).strict();
export const hinkalWithdrawalIntentV1Schema=hinkalWithdrawalIntentSchema;
export const hinkalWithdrawalIntentV2Schema=hinkalWithdrawalIntentSchema.extend({version:z.literal(2),maximumGrossSelectedInputUnits:hinkalGrossInputUnitsSchema}).strict();
export const hinkalWithdrawalIntentAnySchema=z.discriminatedUnion('version',[hinkalWithdrawalIntentV1Schema,hinkalWithdrawalIntentV2Schema]);
export type HinkalWithdrawalPolicy=HinkalPaymentPolicy;
/** The installed withdrawal prover supports exactly 1 token, 2 padded inputs
 * and 1 change output. An attestation cannot expand the offline product scope. */
export function inspectHinkalWithdrawalEnvelope(args:{expectedRequest:unknown;envelope:string;policy:HinkalWithdrawalPolicy}){
 const prepared=inspectHinkalPreparedEnvelope({...args,acceptedEnclaveSigner:args.policy.enclaveSigner}),p=prepared.response;
 const shape=(rows:readonly(readonly unknown[])[],columns:number)=>rows.length===1&&rows[0].length===columns;
 if(![p.inAmounts,p.inH0Ax,p.inH0Ay,p.inTimeStamps].every(rows=>shape(rows,2))||
  ![p.outAmounts,p.outNoteH0Ax,p.outNoteH0Ay,p.encryptedOutputs].every(rows=>shape(rows,1)))throw Error('Withdrawal requires the fixed 1x2x1 circuit dimensions');
 return prepared;
}
/** SDK calculateVariableFeeGrossUp and Hinkal._internalTransact agree on this
 * integer gross-up. The signed public recipient receives exactly the amount. */
export function hinkalWithdrawalAmounts(recipientAmount:bigint,flatFee:bigint,rate=25n){
 if(recipientAmount<=0n||flatFee<0n||rate<0n||rate>=10000n)throw Error('Invalid withdrawal fee inputs');
 const denominator=10000n-rate,base=(recipientAmount*10000n+denominator-1n)/denominator,gross=base+flatFee,delivered=base*(10000n-rate)/10000n;
 if(delivered!==recipientAmount)throw Error('Withdrawal integer fee reconstruction failed');return{gross,flatFee,variableFee:base-recipientAmount,totalFee:gross-recipientAmount,delivered};
}
export function inspectHinkalWithdrawalTerms(args:{intent:unknown;expectedRequest:unknown;policy:HinkalWithdrawalPolicy;nowMs?:number}){
 const intent=hinkalWithdrawalIntentAnySchema.parse(args.intent),r=hinkalExpectedRequestSchema.parse(args.expectedRequest),now=args.nowMs??Date.now();
 if(!Number.isSafeInteger(now)||now<intent.createdAtMs||now>=intent.expiresAtMs||intent.expiresAtMs-intent.createdAtMs>600000||intent.expiresAtMs<=intent.createdAtMs)throw Error('Withdrawal approval expired or clock changed');
 const amount=hinkalWithdrawalAmounts(BigInt(intent.recipientAmount),BigInt(r.feeStructure.flatFee),25n),recipient=getAddress(intent.recipient);
 if(recipient===ZeroAddress||recipient===getAddress(args.policy.hinkalContract)||recipient===getAddress(r.relay)||
  r.chainId!=='1'||getAddress(r.hinkalAddress)!==getAddress(args.policy.hinkalContract)||r.erc20Addresses.length!==1||getAddress(r.erc20Addresses[0])!==intent.token||
  r.amountChanges.length!==1||r.amountChanges[0]!==(-amount.gross).toString()||getAddress(r.externalAddress)!==recipient||r.externalActionId!==''||r.externalActionMetadata!=='0x00'||
  getAddress(r.relay)===ZeroAddress||!args.policy.allowedRelays.some(relay=>getAddress(relay)===getAddress(r.relay))||
  getAddress(r.feeStructure.feeToken)!==intent.token||r.feeStructure.variableRate!=='25'||r.onChainCreation.length!==1||r.onChainCreation[0]!==false||
  r.recipientAddress!==null||r.recipientAmounts!==null||r.selfOutputAmounts!==null||r.slippageValues.length!==1||r.slippageValues[0]!==(-amount.gross).toString()||
  amount.gross>BigInt(intent.maximumTotalDebit)||amount.totalFee>BigInt(intent.maximumTotalFee)||amount.flatFee>BigInt(intent.maximumFlatFee))throw Error('Withdrawal recipient, canonical asset, debit, fee or action differs from review');
 return{intent,request:r,...amount};
}
export function inspectHinkalWithdrawalSelectedGross(args:Parameters<typeof inspectHinkalWithdrawalTerms>[0]&{envelope:string}){
 const terms=inspectHinkalWithdrawalTerms(args),prepared=inspectHinkalWithdrawalEnvelope(args).response;
 return{terms,prepared,gross:inspectHinkalSelectedGross(prepared,0,terms.gross,terms.intent)};
}
export async function reviewHinkalWithdrawal(args:{intent:unknown;expectedRequest:unknown;envelope:string;nullifyingKey:bigint;spendingPublicKey:[string,string];policy:HinkalWithdrawalPolicy;nowMs?:number}){
 const terms=inspectHinkalWithdrawalTerms(args),prepared=inspectHinkalWithdrawalEnvelope(args).response;
 const witness=await verifyHinkalEvmPreparedWitness({...args,acceptedEnclaveSigner:args.policy.enclaveSigner}),now=args.nowMs??Date.now();
 const{verifyHinkalPreparedOwnedOutputs}=await import('./hinkal-owned-change-ciphertext');await verifyHinkalPreparedOwnedOutputs({request:terms.request,prepared,nullifyingKey:args.nullifyingKey,spendingPublicKey:args.spendingPublicKey});
 const gross=inspectHinkalSelectedGross(prepared,0,terms.gross,terms.intent);
 if((args.nowMs??Date.now())>=terms.intent.expiresAtMs||BigInt(witness.outputTimestamp)>BigInt(Math.floor(now/1000)))throw Error('Withdrawal expired during witness review');
 const decimals=terms.intent.token===ZeroAddress?18:6;
 return{...hinkalSelectedGrossReview(gross,terms.intent.version,decimals,decimals===18?'ETH':'USDC'),title:'Hinkal private withdrawal',chainId:1,asset:decimals===18?'ETH':'USDC',decimals,recipient:terms.intent.recipient,recipientAmount:formatUnits(terms.delivered,decimals),
  totalDebit:formatUnits(terms.gross,decimals),flatFee:formatUnits(terms.flatFee,decimals),variableFee:formatUnits(terms.variableFee,decimals),totalFee:formatUnits(terms.totalFee,decimals),
  signedMessageHash:witness.signedMessageHash,payloadDigest:witness.payloadDigest,jobId:witness.jobId,localApprovalExpiresAt:new Date(terms.intent.expiresAtMs).toISOString(),
  spendingAuthorized:false as const,recipientDeliveryVerified:false as const,settlementVerified:false as const};
}
