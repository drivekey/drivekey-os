import {z} from 'zod';
import {getAddress,ZeroAddress,formatUnits} from 'ethers';
import {hinkalExpectedRequestSchema,verifyHinkalEvmPreparedWitness,inspectHinkalPreparedEnvelope} from './hinkal-prepared-witness';
import {inspectHinkalLifiUsdcEthRoute} from './hinkal-usdc-eth-route';
import {HINKAL_PAYMENT_USDC} from './hinkal-payment-review';
import {hinkalSwapOutput,checkHinkalSwapTime,type HinkalSwapPolicy} from './hinkal-swap-review';
import {verifyHinkalOwnedOutputCiphertext} from './hinkal-owned-output-ciphertext';
import {hinkalGrossInputUnitsSchema,inspectHinkalSelectedGross,hinkalSelectedGrossReview} from './hinkal-selected-gross';
const units=z.string().regex(/^(0|[1-9][0-9]{0,38})$/);
export const hinkalReverseSwapIntentSchema=z.object({kind:z.literal('hinkal-usdc-eth-swap-review'),version:z.literal(1),chainId:z.literal(1),maximumDebitUsdc:units,maximumFlatFeeUsdc:units,minimumGrossEthWei:units,minimumNetEthWei:units,
 createdAtMs:z.number().int().safe().nonnegative(),expiresAtMs:z.number().int().safe().nonnegative()}).strict();
export const hinkalReverseSwapIntentV1Schema=hinkalReverseSwapIntentSchema;
export const hinkalReverseSwapIntentV2Schema=hinkalReverseSwapIntentSchema.extend({version:z.literal(2),maximumGrossSelectedInputUnits:hinkalGrossInputUnitsSchema}).strict();
export const hinkalReverseSwapIntentAnySchema=z.discriminatedUnion('version',[hinkalReverseSwapIntentV1Schema,hinkalReverseSwapIntentV2Schema]);
export function inspectHinkalReverseSwapTerms(args:{intent:unknown;expectedRequest:unknown;policy:HinkalSwapPolicy;nowMs?:number}){
 const intent=hinkalReverseSwapIntentAnySchema.parse(args.intent),r=hinkalExpectedRequestSchema.parse(args.expectedRequest),now=args.nowMs??Date.now(),p=args.policy;
 if(!Number.isSafeInteger(now)||now<intent.createdAtMs||now>=intent.expiresAtMs||intent.expiresAtMs<=intent.createdAtMs||intent.expiresAtMs-intent.createdAtMs>600000)throw Error('Reverse swap local review window invalid or expired');
 if(r.chainId!=='1'||getAddress(r.hinkalAddress)!==getAddress(p.hinkalContract)||r.erc20Addresses.length!==2||r.amountChanges.length!==2||r.slippageValues.length!==2||r.onChainCreation.length!==2||getAddress(r.erc20Addresses[0])!==HINKAL_PAYMENT_USDC||getAddress(r.erc20Addresses[1])!==ZeroAddress||r.amountChanges[1]!=='0'||r.externalActionId!=='Lifi'||getAddress(r.externalAddress)!==getAddress(p.route.adapter)||r.onChainCreation[0]!==false||r.onChainCreation[1]!==true||r.recipientAddress!==null||r.recipientAmounts!==null||r.selfOutputAmounts!==null)throw Error('Request is not the reviewed private canonical USDC to ETH swap');
 if(getAddress(r.feeStructure.feeToken)!==HINKAL_PAYMENT_USDC||!['0','35'].includes(r.feeStructure.variableRate)||!Number.isSafeInteger(p.maximumVariableFeeBps)||p.maximumVariableFeeBps<Number(r.feeStructure.variableRate)||p.maximumVariableFeeBps>10000||getAddress(r.relay)===ZeroAddress||!p.allowedRelays?.some(a=>getAddress(a)===getAddress(r.relay)))throw Error('Reverse swap fee or relay differs from compiled policy');
 const debit=-BigInt(r.amountChanges[0]),flat=BigInt(r.feeStructure.flatFee);if(debit<=flat||debit>BigInt(intent.maximumDebitUsdc)||flat>BigInt(intent.maximumFlatFeeUsdc)||r.slippageValues[0]!==(-debit).toString())throw Error('Reverse swap input debit or flat fee exceeds review');
 const route=inspectHinkalLifiUsdcEthRoute(r.externalActionMetadata,{inputUsdc:debit-flat,minimumGrossEthWei:BigInt(intent.minimumGrossEthWei),maximumLifiFeeBps:25},p.route),output=hinkalSwapOutput(BigInt(intent.minimumGrossEthWei),BigInt(r.feeStructure.variableRate)),signedMinimum=BigInt(r.slippageValues[1]);
 if(signedMinimum<=0n||signedMinimum<BigInt(intent.minimumNetEthWei)||signedMinimum>output.net)throw Error('Reverse swap output minimum is not protected by route and signed balance');return{intent,request:r,debit,flat,route,output,signedMinimum};
}
export async function reviewHinkalUsdcEthSwap(args:{intent:unknown;expectedRequest:unknown;envelope:string;nullifyingKey:bigint;spendingPublicKey:[string,string];policy:HinkalSwapPolicy;nowMs?:number}){
 const t=inspectHinkalReverseSwapTerms(args),p=inspectHinkalPreparedEnvelope({...args,acceptedEnclaveSigner:args.policy.enclaveSigner}).response;
 if(p.inAmounts.length!==2||p.inAmounts.some(row=>row.length!==2)||p.outAmounts.length!==2||p.outAmounts.some(row=>row.length!==1)||p.inAmounts[1].some(amount=>amount!=='0')||p.outAmounts[1][0]!=='0')throw Error('Exact supported 2x2x1 reverse witness and USDC-only source notes required');
 const w=await verifyHinkalEvmPreparedWitness({...args,acceptedEnclaveSigner:args.policy.enclaveSigner}),now=args.nowMs??Date.now();if(now>=t.intent.expiresAtMs)throw Error('Reverse swap expired during verification');const timing=checkHinkalSwapTime(w.outputTimestamp,now);
 await verifyHinkalOwnedOutputCiphertext({encrypted:p.onChainEncryptedOutput,H0:[p.h0Ax,p.h0Ay],H1:[p.outH1Ax,p.outH1Ay],nullifyingKey:args.nullifyingKey,spendingPublicKey:args.spendingPublicKey});
 const{verifyHinkalPreparedOwnedOutputs}=await import('./hinkal-owned-change-ciphertext');await verifyHinkalPreparedOwnedOutputs({request:t.request,prepared:p,nullifyingKey:args.nullifyingKey,spendingPublicKey:args.spendingPublicKey});if((args.nowMs??Date.now())>=t.intent.expiresAtMs)throw Error('Reverse swap expired during ciphertext verification');
 const gross=inspectHinkalSelectedGross(p,0,t.debit,t.intent);
 return{...hinkalSelectedGrossReview(gross,t.intent.version,6,'USDC'),title:'Hinkal private USDC to ETH swap',chainId:1,inputDebitUsdc:formatUnits(t.debit,6),relayFeeUsdc:formatUnits(t.flat,6),lifiFeeUsdc:formatUnits(t.route.lifiFeeUsdc,6),minimumGrossEth:formatUnits(t.output.gross,18),minimumNetEth:formatUnits(t.signedMinimum,18),hinkalVariableFeeBps:t.request.feeStructure.variableRate,relay:t.request.relay,hinkalContract:t.request.hinkalAddress,adapter:t.request.externalAddress,contractLastValidSecond:timing.lastValidSecond,localApprovalExpiresAt:new Date(t.intent.expiresAtMs).toISOString(),signedMessageHash:w.signedMessageHash,payloadDigest:w.payloadDigest,jobId:w.jobId,route:t.route,codeIdentityVerified:false as const,spendingAuthorized:false as const};
}
