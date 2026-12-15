// Data-only codec for the approved unfunded Self purpose. Neither this context,
// a proof/signature nor a parsed response grants Native or submission authority.
// The service must run both real pairings before entering the separate key
// purpose. Native must independently hold/recheck fiat, notes, nonce and code.
import {z} from 'zod';
import {Interface,Transaction,getAddress,keccak256,verifyMessage} from 'ethers';
import deployment from './hinkal-deployment-current-pins.json';
import {HINKAL_RELEASE_POLICY} from './hinkal-release-policy';
import {HINKAL_EXECUTION_ABI} from './hinkal-execution-abi';
import {hinkalDepositForkSchema,assertHinkalDepositPreparationAudience} from './hinkal-deposit-audience';
import {reviewOwnedSelfHinkalPayment} from './hinkal-owned-self-payment';
import {reviewOwnedSelfHinkalWithdrawal} from './hinkal-owned-self-withdrawal';
import {ownedSelfSwapReviewDisplay,reviewOwnedSelfHinkalSwap} from './hinkal-owned-self-swap';
import {validateOwnedSelfHinkalProofBundle,validateOwnedSelfHinkalSwapProofBundle,validateOwnedSelfHinkalWithdrawalProofBundle} from './hinkal-owned-self-proof-validation';
import {qualificationDigest} from './qualification-budget';

const hash=z.string().regex(/^0x[0-9a-f]{64}$/),rawHash=z.string().regex(/^[0-9a-f]{64}$/),
 address=z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress),
 quantity=z.string().regex(/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/),
 units=z.string().regex(/^(0|[1-9][0-9]{0,38})$/).refine(v=>BigInt(v)<2n**128n),positive=units.refine(v=>BigInt(v)>0n),
 hex=z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/).max(65538),
 clock=z.number().int().safe().nonnegative();
const abi=new Interface(HINKAL_EXECUTION_ABI);

export function readOwnedSelfTransactionMainPin(){
 if(!HINKAL_RELEASE_POLICY)throw Error('Fixed Self Main policy unavailable.');
 const rows=deployment.contracts.filter(c=>c.name==='main'),main=rows[0];
 if(rows.length!==1||getAddress(main.address)!==getAddress(HINKAL_RELEASE_POLICY.payment.hinkalContract)||keccak256(main.code)!==main.codeHash)
  throw Error('Fixed Self Main code pin differs.');
 return{address:getAddress(main.address),codeHash:hash.parse(main.codeHash)};
}

// Prepared before the VM visit; its exact raw bytes belong in held Native
// custody. The final transaction fingerprint is created only after proving.
export const ownedSelfTransactionContextSchema=z.object({
 kind:z.literal('drivekey-owned-self-hinkal-transaction-context'),version:z.literal(1),chainId:z.literal(1),mode:z.literal('Self'),mainnetAuthority:z.literal(false),
 contextId:z.string().uuid(),deviceId:z.string().uuid(),accountId:hash,owner:address,fork:hinkalDepositForkSchema,
 protocolRequestId:z.string().uuid(),protocolFingerprint:hash,protocolRequestSHA256:rawHash,accountSHA256:rawHash,mainCodeHash:hash,
 nonce:quantity,gasLimit:quantity,maxFeePerGas:quantity,maxPriorityFeePerGas:quantity,maximumNetworkFeeWei:positive,minimumNativeReserveWei:positive,
 observedAtMs:clock,expiresAtMs:clock,
 observation:z.object({blockHash:hash,blockNumber:quantity,blockTimestamp:quantity,nativeBalanceWei:units,
  readerIdentities:z.tuple([z.string().min(1).max(256)])}).strict(),
}).strict();
export type OwnedSelfTransactionContext=z.infer<typeof ownedSelfTransactionContextSchema>;
export const ownedSelfTransactionRequestSchema=z.object({
 kind:z.literal('drivekey-owned-self-hinkal-transaction-request'),version:z.literal(1),chainId:z.literal(1),mainnetAuthority:z.literal(false),
 context:ownedSelfTransactionContextSchema,protocolResultSHA256:rawHash,unsignedTransaction:hex,fingerprint:hash,
}).strict();
export type OwnedSelfTransactionRequest=z.infer<typeof ownedSelfTransactionRequestSchema>;
export type OwnedSelfTransactionProtocol={request:unknown;response:unknown;bundle:unknown;spendingPublicKey:[string,string];
 pins:{protocolRequestSHA256:string;accountSHA256:string;protocolResultSHA256:string}};

export function reviewOwnedSelfTransactionProtocol(request:unknown,nowMs=Date.now()){
 const kind=(request as {kind?:unknown})?.kind;
 if(kind==='drivekey-owned-self-hinkal-swap')return reviewOwnedSelfHinkalSwap(request,nowMs);
 if(kind==='drivekey-owned-self-hinkal-withdrawal')return reviewOwnedSelfHinkalWithdrawal(request,nowMs);
 return reviewOwnedSelfHinkalPayment(request,nowMs);
}

export const ownedSelfTransactionApproval=(fingerprint:string)=>'DriveKey unfunded owned Self EVM transaction approval v1\n'+hash.parse(fingerprint);
function fingerprint(body:Omit<OwnedSelfTransactionRequest,'fingerprint'>){
 return '0x'+qualificationDigest({domain:'drivekey-unfunded-owned-self-EVM-approval-v1',...body});
}

async function compileOwnedSelfTransactionRequest(contextInput:unknown,protocolInput:OwnedSelfTransactionProtocol,nowMs:number){
 const protocol=structuredClone(protocolInput);
 const context=ownedSelfTransactionContextSchema.parse(contextInput),review=await reviewOwnedSelfTransactionProtocol(protocol.request,nowMs),q=review.request;
 const validateBundle=q.kind==='drivekey-owned-self-hinkal-swap'?validateOwnedSelfHinkalSwapProofBundle:
  q.kind==='drivekey-owned-self-hinkal-withdrawal'?validateOwnedSelfHinkalWithdrawalProofBundle:validateOwnedSelfHinkalProofBundle;
 const checked=await validateBundle(protocol.bundle,q,protocol.response,protocol.spendingPublicKey,nowMs),pin=readOwnedSelfTransactionMainPin(),t=context;
 assertHinkalDepositPreparationAudience(t.owner,{readerIdentities:t.observation.readerIdentities,fork:t.fork});
 for(const value of Object.values(protocol.pins))rawHash.parse(value);
 if(t.owner!==q.owner||t.deviceId!==q.deviceId||t.accountId!==q.accountId||qualificationDigest(t.fork)!==qualificationDigest(q.fork)||
  t.protocolRequestId!==q.requestId||t.protocolFingerprint!==review.fingerprint||
  t.protocolRequestSHA256!==protocol.pins.protocolRequestSHA256||t.accountSHA256!==protocol.pins.accountSHA256||t.mainCodeHash!==pin.codeHash||
  t.observation.blockHash!==q.selection.blockHash||t.observation.blockNumber!==q.selection.blockNumber||t.observation.blockTimestamp!==q.selection.blockTimestamp)
  throw Error('Self transaction context differs from exact account, fork, source or media.');
 if(!Number.isSafeInteger(nowMs)||nowMs<t.observedAtMs||nowMs>=t.expiresAtMs||t.observedAtMs<q.intent.createdAtMs||
  t.expiresAtMs<=t.observedAtMs||t.expiresAtMs-t.observedAtMs>600000||t.expiresAtMs>q.intent.expiresAtMs||
  BigInt(t.observation.blockTimestamp)>BigInt(Math.floor(nowMs/1000)))throw Error('Self transaction context or original approval expired.');
 const gas=BigInt(t.gasLimit),fee=gas*BigInt(t.maxFeePerGas);
 if(BigInt(t.nonce)>4294967295n||gas<21000n||gas>2000000n||BigInt(t.maxFeePerGas)===0n||BigInt(t.maxPriorityFeePerGas)>BigInt(t.maxFeePerGas)||
  fee!==BigInt(t.maximumNetworkFeeWei)||BigInt(t.observation.nativeBalanceWei)<fee+BigInt(t.minimumNativeReserveWei))
  throw Error('Self exact nonce, gas, network debit or native reserve differs.');
 const p=checked.bundle.payload,data=abi.encodeFunctionData('transact',[p.a,p.b,p.c,p.dimData,p.circomData]);
 const unsignedTransaction=Transaction.from({type:2,chainId:1,to:pin.address,value:0n,data,nonce:Number(BigInt(t.nonce)),gasLimit:gas,
  maxFeePerGas:BigInt(t.maxFeePerGas),maxPriorityFeePerGas:BigInt(t.maxPriorityFeePerGas),accessList:[]}).unsignedSerialized;
 const body:Omit<OwnedSelfTransactionRequest,'fingerprint'>={kind:'drivekey-owned-self-hinkal-transaction-request',version:1,chainId:1,mainnetAuthority:false,
  context,protocolResultSHA256:protocol.pins.protocolResultSHA256,unsignedTransaction};
 return {request:ownedSelfTransactionRequestSchema.parse({...body,fingerprint:fingerprint(body)}),review,pin};
}

export async function buildOwnedSelfTransactionRequest(contextInput:unknown,protocol:OwnedSelfTransactionProtocol,nowMs=Date.now()){
 return (await compileOwnedSelfTransactionRequest(contextInput,protocol,nowMs)).request;
}

export async function reviewOwnedSelfTransactionRequest(input:unknown,protocol:OwnedSelfTransactionProtocol,nowMs=Date.now()){
 const request=ownedSelfTransactionRequestSchema.parse(input);
 const {request:expected,review:r,pin}=await compileOwnedSelfTransactionRequest(request.context,protocol,nowMs);
 if(qualificationDigest(request)!==qualificationDigest(expected))throw Error('Self EVM request differs from the exact proof and financial context.');
 const detail='tokens' in r?ownedSelfSwapReviewDisplay(r):{
  ...('recipient' in r?{publicRecipient:r.recipient}:{recipientInfo:r.request.intent.recipientInfo}),
  asset:r.request.intent.token,recipientAmountBaseUnits:r.recipientAmount,
 };
 return{request,fingerprint:request.fingerprint,owner:r.request.owner,...detail,
  selectedGrossInputUnits:r.selectedGross,ownChangeUnits:r.ownChange,
  contract:pin.address,mainCodeHash:pin.codeHash,nonce:request.context.nonce,gasLimit:request.context.gasLimit,
  maxFeePerGas:request.context.maxFeePerGas,maxPriorityFeePerGas:request.context.maxPriorityFeePerGas,
  minimumNativeReserveWei:request.context.minimumNativeReserveWei,
  maximumNetworkFeeWei:request.context.maximumNetworkFeeWei,maximumFundingDebitWei:request.context.maximumNetworkFeeWei,
  expiresAt:new Date(request.context.expiresAtMs).toISOString(),pairingsVerified:false as const,budgetReservationRequired:true as const,
  spendingAuthorized:false as const,financialAuthority:false as const,mainnetAuthority:false as const};
}

export const ownedSelfTransactionResponseSchema=z.object({kind:z.literal('drivekey-owned-self-hinkal-transaction-response'),version:z.literal(1),chainId:z.literal(1),mainnetAuthority:z.literal(false),
 requestId:z.string().uuid(),deviceId:z.string().uuid(),accountId:hash,owner:address,fork:hinkalDepositForkSchema,fingerprint:hash,signedAt:z.string().datetime(),
 rawSignedTransaction:hex,transactionHash:hash,approvalSignature:z.string().regex(/^0x[0-9a-fA-F]{130}$/)}).strict();

async function verifySignedResponse(input:unknown,requestInput:unknown,protocol:OwnedSelfTransactionProtocol,nowMs:number,historical:boolean){
 const response=ownedSelfTransactionResponseSchema.parse(input),at=Date.parse(response.signedAt);
 if(!Number.isSafeInteger(nowMs)||!Number.isSafeInteger(at)||at>nowMs)throw Error('Self EVM signature clock differs.');
 const snapshot=structuredClone(protocol);
 const reviewed=await reviewOwnedSelfTransactionRequest(requestInput,snapshot,historical?at:nowMs),r=reviewed.request,t=r.context,tx=Transaction.from(response.rawSignedTransaction);
 const bundleTime=(snapshot.bundle as {generatedAtMs?:unknown})?.generatedAtMs;
 if(response.requestId!==t.contextId||response.deviceId!==t.deviceId||response.accountId!==t.accountId||response.owner!==t.owner||qualificationDigest(response.fork)!==qualificationDigest(t.fork)||
  response.fingerprint!==r.fingerprint||at<t.observedAtMs||at>=t.expiresAtMs||typeof bundleTime!=='number'||at<bundleTime||
  tx.from!==t.owner||tx.hash!==response.transactionHash||tx.unsignedSerialized!==r.unsignedTransaction||
  getAddress(verifyMessage(ownedSelfTransactionApproval(r.fingerprint),response.approvalSignature))!==t.owner)
  throw Error('Self EVM signature differs from exact reviewed transaction.');
 return{response,reviewed,historicalOnly:historical,liveAuthorityRestored:false as const,pairingsVerified:false as const,financialAuthority:false as const,mainnetAuthority:false as const};
}
export function verifyFreshOwnedSelfTransactionResponse(input:unknown,request:unknown,protocol:OwnedSelfTransactionProtocol,nowMs=Date.now()){
 return verifySignedResponse(input,request,protocol,nowMs,false);
}
export function inspectHistoricalOwnedSelfTransactionResponse(input:unknown,request:unknown,protocol:OwnedSelfTransactionProtocol,nowMs=Date.now()){
 return verifySignedResponse(input,request,protocol,nowMs,true);
}
