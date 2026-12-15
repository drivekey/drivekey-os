import {z} from 'zod';
import {ZeroAddress,Transaction,getAddress,keccak256,toUtf8Bytes,verifyMessage} from 'ethers';
import {hinkalProoflessDepositInterface as hinkalDepositInterface} from './hinkal-proofless-deposit-abi';
import {HINKAL_PAYMENT_USDC} from './hinkal-payment-review';
import {HINKAL_RELEASE_POLICY} from './hinkal-release-policy';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {hinkalUsdcInterface} from './hinkal-usdc-rpc-policy';
import {hinkalDepositForkSchema,hinkalDepositReaderIdentitiesSchema,assertHinkalDepositPreparationAudience} from './hinkal-deposit-audience';
const units=z.string().regex(/^(0|[1-9][0-9]{0,38})$/),uint256=z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(value=>BigInt(value)<2n**256n),positive=units.refine(value=>BigInt(value)>0n&&BigInt(value)<2n**128n),
 address=z.string().transform(getAddress),hex=z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/).max(8194),quantity=z.string().regex(/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/),hash=z.string().regex(/^0x[0-9a-f]{64}$/);
const publicPlan=z.object({kind:z.literal('drivekey-hinkal-public-usdc-deposit'),version:z.literal(1),
 transaction:z.object({chainId:z.literal(1),from:address,to:address,value:z.literal('0x0'),data:hex}).strict(),amountUnits:positive,recipientInfo:z.string().max(512),
 publicFunding:z.literal(true),gasEstimateRequired:z.literal(true),totalSpendCapApproved:z.literal(false),fundingAuthorized:z.literal(false)}).strict();
type PublicPlan=z.infer<typeof publicPlan>;
const target=()=>{if(!HINKAL_RELEASE_POLICY)throw Error('Hinkal deposit release policy unavailable');return getAddress(HINKAL_RELEASE_POLICY.payment.hinkalContract);};

export async function inspectHinkalPublicUsdcDeposit(input:unknown){
 const p=publicPlan.parse(input),tx=p.transaction,recipient=await parseHinkalPrivateRecipient(p.recipientInfo),d=hinkalDepositInterface.decodeFunctionData('prooflessDeposit',tx.data);
 if(tx.from===ZeroAddress||tx.to!==target()||hinkalDepositInterface.encodeFunctionData('prooflessDeposit',d).toLowerCase()!==tx.data.toLowerCase()||
  d.erc20Addresses.length!==1||d.erc20Addresses[0]!==HINKAL_PAYMENT_USDC||d.amounts.length!==1||d.amounts[0]!==BigInt(p.amountUnits)||
  d.stealthAddressStructures.length!==1||d.onChainEncryptedOutputs.length!==1||d.createBlockedUtxos||d.orderId!=='')throw Error('Unreviewed Hinkal USDC deposit calldata');
 const s=d.stealthAddressStructures[0];if([s.H0x,s.H0y,s.H1x,s.H1y,s.stealthAddress].map(String).join(',')!==[...recipient.H0,...recipient.H1,recipient.stealthAddress].join(','))throw Error('USDC deposit recipient differs');
 if(!/^0x02[0-9a-fA-F]+$/.test(d.onChainEncryptedOutputs[0])||d.onChainEncryptedOutputs[0].length<200)throw Error('USDC deposit encrypted receiving data unavailable');
 return {plan:p,asset:'USDC' as const,decimals:6 as const,token:HINKAL_PAYMENT_USDC,contract:target(),recipientInfo:recipient.recipientInfo,
  amountUnits:p.amountUnits,spendingAuthorized:false as const,recipientCiphertextDecryptabilityVerified:false as const};
}
const stepSchema=z.object({kind:z.literal('drivekey-hinkal-usdc-deposit-step'),version:z.literal(1),requestId:z.string().uuid(),deviceId:z.string().uuid(),accountId:hash,
 action:z.enum(['approve-exact','revoke-before-approval','deposit']),deposit:publicPlan,
 transaction:z.object({chainId:z.literal(1),from:address,to:address,value:z.literal('0x0'),data:hex,nonce:quantity,gasLimit:quantity,maxFeePerGas:quantity,maxPriorityFeePerGas:quantity}).strict(),
 maximumNetworkFeeWei:positive,minimumNativeReserveWei:positive,observedAtMs:z.number().safe().int(),expiresAtMs:z.number().safe().int(),
 observation:z.object({allowanceUnits:uint256,usdcBalanceUnits:units,nativeBalanceWei:units,blockHash:hash,blockNumber:quantity,readerIdentities:hinkalDepositReaderIdentitiesSchema,fork:hinkalDepositForkSchema.optional()}).strict(),
 fingerprint:hash}).strict();
export type HinkalUsdcDepositStep=z.infer<typeof stepSchema>;
export function parseHinkalUsdcDepositStep(input:unknown){const request=stepSchema.parse(input);assertHinkalDepositPreparationAudience(request.transaction.from,request.observation);return request;}
function canonical(x:any):string{return Array.isArray(x)?'['+x.map(canonical).join(',')+']':x&&typeof x==='object'?'{'+Object.entries(x).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}':JSON.stringify(x);}
export function hinkalUsdcDepositStepFingerprint(input:Omit<HinkalUsdcDepositStep,'fingerprint'>|HinkalUsdcDepositStep){const {fingerprint:_,...body}=input as HinkalUsdcDepositStep;return keccak256(toUtf8Bytes('DriveKey Hinkal USDC deposit step v1\n'+canonical(body)));}
export const hinkalUsdcDepositApproval=(fingerprint:string)=>'DriveKey Hinkal USDC deposit step approval v1\n'+hash.parse(fingerprint);
export function hinkalUsdcDepositUnsignedTransaction(input:unknown){
 const {transaction:t}=parseHinkalUsdcDepositStep(input);
 return Transaction.from({type:2,chainId:1,to:t.to,value:0n,data:t.data,nonce:Number(BigInt(t.nonce)),gasLimit:BigInt(t.gasLimit),maxFeePerGas:BigInt(t.maxFeePerGas),maxPriorityFeePerGas:BigInt(t.maxPriorityFeePerGas),accessList:[]}).unsignedSerialized;
}
export const hinkalUsdcDepositResponseSchema=z.object({kind:z.literal('drivekey-hinkal-usdc-deposit-response'),version:z.literal(1),requestId:z.string().uuid(),deviceId:z.string().uuid(),fingerprint:hash,
 signedAt:z.string().datetime(),rawSignedTransaction:hex.max(16386),transactionHash:hash,approvalSignature:z.string().regex(/^0x[0-9a-fA-F]{130}$/)}).strict();
export function verifyHinkalUsdcDepositResponse(input:unknown,request:unknown,nowMs=Date.now(),requireFresh=true){
 const r=parseHinkalUsdcDepositStep(request),s=hinkalUsdcDepositResponseSchema.parse(input),tx=Transaction.from(s.rawSignedTransaction),at=Date.parse(s.signedAt);
 if(r.fingerprint!==hinkalUsdcDepositStepFingerprint(r)||s.requestId!==r.requestId||s.deviceId!==r.deviceId||s.fingerprint!==r.fingerprint||
  !Number.isSafeInteger(nowMs)||at<r.observedAtMs||at>=r.expiresAtMs||at>nowMs||requireFresh&&nowMs>=r.expiresAtMs||
  tx.from!==r.transaction.from||tx.hash!==s.transactionHash||tx.unsignedSerialized!==hinkalUsdcDepositUnsignedTransaction(r)||
  getAddress(verifyMessage(hinkalUsdcDepositApproval(r.fingerprint),s.approvalSignature))!==r.transaction.from)throw Error('USDC deposit response differs from the exact reviewed request');
 return s;
}

/** Pure offline review. The caller supplies its independently loaded funding
 * wallet/account and locally derived private receiving details, never values
 * taken from the imported request as authority. No signing/broadcast occurs. */
export async function reviewHinkalUsdcDepositStep(input:unknown,expected:{fundingAddress:string;deviceId:string;accountId:string;recipientInfo:string},nowMs=Date.now()){
 const r=parseHinkalUsdcDepositStep(input),p=(await inspectHinkalPublicUsdcDeposit(r.deposit)).plan,tx=r.transaction;
 if(r.fingerprint!==hinkalUsdcDepositStepFingerprint(r)||tx.from!==getAddress(expected.fundingAddress)||p.transaction.from!==tx.from||r.deviceId!==expected.deviceId||r.accountId!==expected.accountId||p.recipientInfo!==expected.recipientInfo||
  !Number.isSafeInteger(nowMs)||nowMs<r.observedAtMs||nowMs>=r.expiresAtMs||r.expiresAtMs-r.observedAtMs!==600000||BigInt(tx.nonce)>4294967295n)throw Error('USDC deposit step wallet, receiving identity, fingerprint or lifetime differs');
 const allowance=BigInt(r.observation.allowanceUnits),amount=BigInt(p.amountUnits),action=allowance===0n?'approve-exact':allowance===amount?'deposit':'revoke-before-approval';
 const wanted=action==='deposit'?p.transaction:{chainId:1,from:tx.from,to:HINKAL_PAYMENT_USDC,value:'0x0',data:hinkalUsdcInterface.encodeFunctionData('approve',[target(),action==='approve-exact'?amount:0n])};
 if(r.action!==action||tx.to!==wanted.to||tx.data.toLowerCase()!==wanted.data.toLowerCase()||BigInt(r.observation.usdcBalanceUnits)<amount||
  BigInt(tx.gasLimit)<21000n||BigInt(tx.gasLimit)>2000000n||BigInt(tx.maxPriorityFeePerGas)>BigInt(tx.maxFeePerGas)||BigInt(tx.maxFeePerGas)===0n||
  BigInt(tx.gasLimit)*BigInt(tx.maxFeePerGas)>BigInt(r.maximumNetworkFeeWei)||BigInt(r.observation.nativeBalanceWei)<BigInt(tx.gasLimit)*BigInt(tx.maxFeePerGas)+BigInt(r.minimumNativeReserveWei)||
  !r.observation.readerIdentities[0])throw Error('USDC deposit step amount, permission, gas or reserve differs');
 return {request:r,executionEnvironment:assertHinkalDepositPreparationAudience(tx.from,r.observation),action:r.action,chainId:1 as const,asset:'USDC' as const,decimals:6 as const,token:HINKAL_PAYMENT_USDC,
  fundingAddress:tx.from,recipientInfo:p.recipientInfo,amountUnits:p.amountUnits,spender:r.action==='deposit'?null:target(),
  permissionUnits:r.action==='approve-exact'?p.amountUnits:'0',maximumNetworkFeeWei:(BigInt(tx.gasLimit)*BigInt(tx.maxFeePerGas)).toString(),
  spendingAuthorized:false as const,budgetReservationRequired:true as const,settlementVerified:false as const};
}

export {publicPlan as hinkalPublicUsdcDepositSchema,positive as hinkalUsdcAmountSchema,quantity as hinkalUsdcQuantitySchema};
export type {PublicPlan as HinkalPublicUsdcDepositPlan};
