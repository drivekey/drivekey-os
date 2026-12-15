import {id,toBeHex,ZeroAddress} from 'ethers';
import {z} from 'zod';
import {getHinkalCrypto} from './hinkal-crypto-runtime';
import {assertHinkalDepositPreparationAudience} from './hinkal-deposit-audience';
import {computeHinkalEvmCalldataHash,computeHinkalEvmSpendingHash,HINKAL_FIELD,type HinkalEvmSpendingPreimage} from './hinkal-evm-commitments';
import {checkHinkalJoblessWitness,type HinkalJoblessCapsule} from './hinkal-jobless-proof';
import {inspectHinkalLifiNativeRoute} from './hinkal-lifi-route';
import {inspectHinkalLifiUsdcEthRoute} from './hinkal-usdc-eth-route';
import {hashHinkalFields} from './hinkal-note-crypto';
import {verifyHinkalOwnedNoteCiphertext} from './hinkal-owned-change-ciphertext';
import {verifyHinkalDepositCiphertext} from './hinkal-deposit-ciphertext';
import {buildOwnedSelfHinkalInputRows,ownedSelfHinkalConstructionSchema,ownedSelfHinkalPaymentRequestSchema,ownedSelfHinkalPaymentResponseSchema,
 sealOwnedSelfHinkalNote,sealOwnedSelfHinkalText} from './hinkal-owned-self-payment';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {createHinkalReceivingAddress} from './hinkal-receiving-address';
import {HINKAL_PAYMENT_USDC} from './hinkal-payment-review';
import {HINKAL_RELEASE_POLICY} from './hinkal-release-policy';
import {hinkalGrossInputUnitsSchema} from './hinkal-selected-gross';
import {qualificationDigest} from './qualification-budget';

const units=hinkalGrossInputUnitsSchema;
const swapIntent=z.object({
 kind:z.literal('hinkal-owned-self-swap-review'),version:z.literal(1),chainId:z.literal(1),
 direction:z.enum(['eth-usdc','usdc-eth']),
 inputAmountUnits:units,maximumGrossSelectedInputUnits:units,
 quotedOutputUnits:units,minimumOutputUnits:units,
 maximumLifiFeeUnits:z.union([units,z.literal('0')]),
 routeData:z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/).max(32770),
 createdAtMs:z.number().int().safe().nonnegative(),expiresAtMs:z.number().int().safe().nonnegative(),
}).strict();

export const ownedSelfHinkalSwapRequestSchema=ownedSelfHinkalPaymentRequestSchema.extend({
 kind:z.literal('drivekey-owned-self-hinkal-swap'),intent:swapIntent,
}).strict();
export type OwnedSelfHinkalSwapRequest=z.infer<typeof ownedSelfHinkalSwapRequestSchema>;
export const ownedSelfHinkalSwapResponseSchema=ownedSelfHinkalPaymentResponseSchema.extend({
 kind:z.literal('drivekey-owned-self-hinkal-swap-response'),
}).strict();

const fingerprintFor=(request:OwnedSelfHinkalSwapRequest)=>
 '0x'+qualificationDigest(['DriveKey owned fork Self swap v1',request]);
export const ownedSelfHinkalSwapFingerprint=(input:unknown)=>fingerprintFor(ownedSelfHinkalSwapRequestSchema.parse(input));
export const ownedSelfSwapMessageSeed=(fingerprint:string)=>(BigInt(fingerprint)%(2n**248n-1n)+1n).toString();
export const OWNED_SELF_SWAP_ACTION_ID=(BigInt(id('Lifi'))%HINKAL_FIELD).toString();

export function reviewOwnedSelfHinkalSwap(input:unknown,nowMs=Date.now()){
 const request=ownedSelfHinkalSwapRequestSchema.parse(input),{intent,selection,owner,fork}=request;
 assertHinkalDepositPreparationAudience(owner,{fork,readerIdentities:['owned-anvil/'+fork.sessionId]});
 const policy=HINKAL_RELEASE_POLICY?.swap;
 if(!policy||!Number.isSafeInteger(nowMs)||nowMs<intent.createdAtMs||nowMs>=intent.expiresAtMs||
    intent.expiresAtMs-intent.createdAtMs>600000||BigInt(selection.blockNumber)<=BigInt(fork.upstreamAnchor.number)||
    BigInt(selection.blockTimestamp)>BigInt(Math.floor(nowMs/1000))||selection.notes.some(note=>BigInt(note.timestamp)>BigInt(selection.blockTimestamp)))
  throw Error('Self swap requires a live approval, pinned policy and local fork observation.');
 const amount=BigInt(intent.inputAmountUnits),quoted=BigInt(intent.quotedOutputUnits),minimum=BigInt(intent.minimumOutputUnits);
 const selectedGross=selection.notes.reduce((sum,note)=>sum+BigInt(note.amount),0n);
 if(selectedGross<amount||selectedGross>BigInt(intent.maximumGrossSelectedInputUnits)||
    new Set(selection.notes.map(note=>note.commitment)).size!==selection.notes.length||
    new Set(selection.notes.map(note=>note.nullifier)).size!==selection.notes.length)
  throw Error('Self swap selected notes, full gross or input debit differ.');
 if(minimum>quoted||minimum*10000n<quoted*9900n)
  throw Error('Self swap minimum must enforce the one percent slippage limit.');
 const native=intent.direction==='eth-usdc';
 const tokens:[string,string]=native?[ZeroAddress,HINKAL_PAYMENT_USDC]:[HINKAL_PAYMENT_USDC,ZeroAddress];
 const route=native
  ?inspectHinkalLifiNativeRoute(intent.routeData,{inputWei:amount,minimumGrossUsdc:minimum,maximumLifiFeeBps:25},policy.route)
  :inspectHinkalLifiUsdcEthRoute(intent.routeData,{inputUsdc:amount,minimumGrossEthWei:minimum,maximumLifiFeeBps:25},policy.route);
 const lifiFeeUnits='lifiFeeWei' in route?route.lifiFeeWei:route.lifiFeeUsdc;
 if(BigInt(lifiFeeUnits)>BigInt(intent.maximumLifiFeeUnits))throw Error('Self swap LI.FI fee exceeds the exact bound.');
 return {request,fingerprint:fingerprintFor(request),tokens,selectedGross:selectedGross.toString(),
  ownChange:(selectedGross-amount).toString(),lifiFeeUnits,route,contract:policy.hinkalContract,adapter:policy.route.adapter,
  mainnetAuthority:false as const,financialAuthority:false as const};
}

export function ownedSelfSwapReviewDisplay(review:ReturnType<typeof reviewOwnedSelfHinkalSwap>){
 const {intent}=review.request;
 return {asset:review.tokens[0],outputAsset:review.tokens[1],direction:intent.direction,
  inputAmountBaseUnits:intent.inputAmountUnits,quotedOutputBaseUnits:intent.quotedOutputUnits,
  minimumOutputBaseUnits:intent.minimumOutputUnits,lifiFeeBaseUnits:review.lifiFeeUnits,adapter:review.adapter,
  routeCalldataHash:review.route.calldataHash};
}

export async function verifyOwnedSelfHinkalSwapResponse(
 requestInput:unknown,responseInput:unknown,pub:[string,string],signedMessageHash:string,nowMs=Date.now(),
){
 const {request,fingerprint}=reviewOwnedSelfHinkalSwap(requestInput,nowMs);
 const response=ownedSelfHinkalSwapResponseSchema.parse(responseInput),signedAt=Date.parse(response.signedAt);
 if(response.requestId!==request.requestId||response.deviceId!==request.deviceId||response.accountId!==request.accountId||
    response.owner!==request.owner||qualificationDigest(response.fork)!==qualificationDigest(request.fork)||
    response.fingerprint!==fingerprint||response.signedMessageHash!==signedMessageHash||
    qualificationDigest(response.spendingPublicKey)!==qualificationDigest(pub)||!Number.isSafeInteger(signedAt)||
    signedAt<request.intent.createdAtMs||signedAt>=request.intent.expiresAtMs||signedAt>nowMs)
  throw Error('Self swap signature differs from the exact request, account or clock.');
 const crypto=await getHinkalCrypto();
 const signature={R8:response.eddsaSignature.R8.map(BigInt) as [bigint,bigint],S:BigInt(response.eddsaSignature.S)};
 if(!crypto.verify(BigInt(signedMessageHash),signature,pub.map(BigInt) as [bigint,bigint]))
  throw Error('Invalid Self swap spending signature.');
 return response;
}

export async function createOwnedSelfHinkalSwapConstruction(input:unknown,view:bigint,pub:[string,string],nowMs=Date.now()){
 const review=reviewOwnedSelfHinkalSwap(input,nowMs),[inputToken,outputToken]=review.tokens;
 const change=await createHinkalReceivingAddress(view,pub),transaction=await createHinkalReceivingAddress(view,pub);
 const timestamp=String(Math.floor(nowMs/1000));
 return ownedSelfHinkalConstructionSchema.parse({
  changeRecipientInfo:change.recipientInfo,transactionRecipientInfo:transaction.recipientInfo,
  messageSeed:ownedSelfSwapMessageSeed(review.fingerprint),outTimeStamp:timestamp,
  encryptedOutputs:[sealOwnedSelfHinkalNote(change,inputToken,review.ownChange,timestamp),
   sealOwnedSelfHinkalNote(change,outputToken,'0',timestamp)],
  onChainEncryptedOutput:sealOwnedSelfHinkalText(transaction.encryptionPublicKey+toBeHex(BigInt(transaction.stealthAddress)),transaction.encryptionPublicKey),
 });
}

/** Build the official two-token swap circuit with one input change slot and
 * the other token's note created on chain for the source's stealth identity. */
export async function prepareOwnedSelfHinkalSwap(input:unknown,constructionInput:unknown,view:bigint,pub:[string,string],nowMs=Date.now()){
 const review=reviewOwnedSelfHinkalSwap(input,nowMs),{request}=review,{intent,selection,owner}=request;
 const construction=ownedSelfHinkalConstructionSchema.parse(constructionInput),timestamp=BigInt(construction.outTimeStamp);
 if(construction.messageSeed!==ownedSelfSwapMessageSeed(review.fingerprint)||
    timestamp<BigInt(Math.floor(intent.createdAtMs/1000))||timestamp>BigInt(Math.floor(nowMs/1000))||
    selection.notes.some(note=>BigInt(note.timestamp)>timestamp))throw Error('Self swap message or output timestamp differs.');
 const change=await parseHinkalPrivateRecipient(construction.changeRecipientInfo);
 const transaction=await parseHinkalPrivateRecipient(construction.transactionRecipientInfo);
 if(change.stealthAddress===transaction.stealthAddress)throw Error('Self swap output and change identities must be distinct.');
 await verifyHinkalDepositCiphertext({encrypted:construction.onChainEncryptedOutput,recipientInfo:transaction.recipientInfo,
  nullifyingKey:view,spendingPublicKey:pub});
 const [inputToken,outputToken]=review.tokens;
 const ownedChange=await verifyHinkalOwnedNoteCiphertext({encrypted:construction.encryptedOutputs[0],
  note:{token:inputToken,amount:review.ownChange,timestamp:construction.outTimeStamp,H0:change.H0},
  nullifyingKey:view,spendingPublicKey:pub});
 await verifyHinkalOwnedNoteCiphertext({encrypted:construction.encryptedOutputs[1],
  note:{token:outputToken,amount:'0',timestamp:construction.outTimeStamp,H0:change.H0},
  nullifyingKey:view,spendingPublicKey:pub});
 if(ownedChange.spendableNote&&selection.notes.some(note=>note.commitment===ownedChange.commitment))
  throw Error('Self swap change aliases a selected input.');
 const rows=await buildOwnedSelfHinkalInputRows(selection.notes,inputToken,transaction.H0,view,pub);
 const padding=await buildOwnedSelfHinkalInputRows([],outputToken,transaction.H0,view,pub);
 const amount=BigInt(intent.inputAmountUnits),message=(await hashHinkalFields([BigInt(construction.messageSeed)])).toString();
 const calldataPreimage={
  publicSignalCount:20,relay:ZeroAddress,message,externalAddress:review.adapter,externalActionId:OWNED_SELF_SWAP_ACTION_ID,
  externalActionMetadata:intent.routeData,slippageValues:[(-amount).toString(),intent.minimumOutputUnits],
  encryptedOutputs:construction.encryptedOutputs.map(cipher=>[cipher]),onChainEncryptedOutput:construction.onChainEncryptedOutput,
  onChainCreation:[false,true],fee:{token:inputToken,flat:'0',variableRate:'0'},originalSender:owner,
 };
 const calldataHash=computeHinkalEvmCalldataHash(calldataPreimage).toString();
 const publicPreimage:HinkalEvmSpendingPreimage={
  chainId:1,verifyingContract:review.contract,rootHashHinkal:selection.rootHash,
  erc20TokenAddresses:review.tokens,amountChanges:[(HINKAL_FIELD-amount).toString(),'0'],
  outTimeStamp:construction.outTimeStamp,inNullifiers:[rows.nullifiers,padding.nullifiers],
  outCommitments:[[ownedChange.commitment],['0']],calldataHash,message,
  outH1Ax:transaction.H1[0],outH1Ay:transaction.H1[1],H0Ax:transaction.H0[0],H0Ay:transaction.H0[1],
 };
 const capsule:HinkalJoblessCapsule={
  kind:'hinkal-jobless-proof-capsule',version:1,createdAtMs:intent.createdAtMs,expiresAtMs:intent.expiresAtMs,publicPreimage,calldataPreimage,
  witness:{
   rootHashHinkal:selection.rootHash,spendingPublicKey:pub,nullifyingPrivateKey:view.toString(),
   erc20TokenAddresses:review.tokens.map(token=>BigInt(token).toString()),amountChanges:publicPreimage.amountChanges,
   inAmounts:[rows.amounts,padding.amounts],inH0Ax:[rows.xs,padding.xs],inH0Ay:[rows.ys,padding.ys],
   inTimeStamps:[rows.times,padding.times],inNullifiers:publicPreimage.inNullifiers,
   inCommitmentSiblings:[rows.siblings,padding.siblings],inCommitmentSiblingSides:[rows.sides,padding.sides],
   outAmounts:[[review.ownChange],['0']],outTimeStamp:construction.outTimeStamp,
   outPublicKeys:[[review.ownChange==='0'?'0':change.stealthAddress],['0']],outCommitments:publicPreimage.outCommitments,
   calldataHash,messageSeed:construction.messageSeed,H0Ax:transaction.H0[0],H0Ay:transaction.H0[1],
   signedMessageHash:computeHinkalEvmSpendingHash(publicPreimage).toString(),
  },
 };
 await checkHinkalJoblessWitness(capsule,nowMs);
 return {request,construction,capsule,rootIndex:selection.rootIndex,review,fingerprint:review.fingerprint};
}
