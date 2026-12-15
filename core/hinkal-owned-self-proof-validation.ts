// Data-only historical validation. Pairing verification and live Host/note/
// ledger authority are separate; parsing this media cannot restore either.
import {z} from 'zod';
import {ZeroAddress,getAddress} from 'ethers';
import {solidityProofSchema} from './hinkal-local-proof-bundle';
import {hinkalDepositForkSchema} from './hinkal-deposit-audience';
import {ownedSelfHinkalPaymentFingerprint,ownedSelfHinkalMessageSeed,ownedSelfHinkalPaymentResponseSchema,reviewOwnedSelfHinkalPayment,verifyOwnedSelfHinkalPaymentResponse} from './hinkal-owned-self-payment';
import {HINKAL_FIELD,computeHinkalEvmCalldataHash,computeHinkalEvmSpendingHash} from './hinkal-evm-commitments';
import {HINKAL_RELEASE_POLICY} from './hinkal-release-policy';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {deriveHinkalRecipientCommitment,hashHinkalFields} from './hinkal-note-crypto';
import {qualificationDigest} from './qualification-budget';
import {ownedSelfHinkalWithdrawalMessageSeed,ownedSelfHinkalWithdrawalResponseSchema,reviewOwnedSelfHinkalWithdrawal,verifyOwnedSelfHinkalWithdrawalResponse} from './hinkal-owned-self-withdrawal';
import {OWNED_SELF_SWAP_ACTION_ID,ownedSelfHinkalSwapResponseSchema,ownedSelfSwapMessageSeed,reviewOwnedSelfHinkalSwap,verifyOwnedSelfHinkalSwapResponse} from './hinkal-owned-self-swap';
import {hinkalGrossInputUnitsSchema} from './hinkal-selected-gross';
const field=z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(v=>BigInt(v)<HINKAL_FIELD),uint=z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(v=>BigInt(v)<2n**256n),hash=z.string().regex(/^0x[0-9a-f]{64}$/),address=z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress),cipher=z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/).max(2050),matrix=z.array(z.tuple([field,field])).length(1);
const proofBundle=z.object({kind:z.literal('drivekey-owned-self-hinkal-local-proof'),version:z.literal(1),fork:hinkalDepositForkSchema,fingerprint:hash,generatedAtMs:z.number().int().safe().nonnegative(),main:solidityProofSchema,mainPublicSignals:z.array(field).length(16),commitment:solidityProofSchema,commitmentPublicSignals:z.array(field).length(5),payload:z.object({
 chainId:z.literal(1),a:solidityProofSchema.shape.a,b:solidityProofSchema.shape.b,c:solidityProofSchema.shape.c,dimData:z.object({tokenNumber:z.literal(1),nullifierAmount:z.literal(2),outputAmount:z.literal(2)}).strict(),
 circomData:z.object({rootHashHinkal:field,rootHashHinkalIndex:uint,erc20TokenAddresses:z.tuple([address]),amountChanges:z.tuple([z.literal('0')]),inputNullifiers:matrix,outCommitments:matrix,encryptedOutputs:z.tuple([z.tuple([cipher,cipher])]),onChainEncryptedOutput:cipher,onChainCreation:z.tuple([z.literal(false)]),slippageValues:z.tuple([z.literal('0')]),feeStructure:z.object({feeToken:address,flatFee:z.literal('0'),variableRate:z.literal('0')}).strict(),
  stealthAddressStructure:z.object({H0x:field,H0y:field,H1x:field,H1y:field,stealthAddress:field}).strict(),timeStamp:field,calldataHash:field,emporiumMessage:field,publicSignalCount:z.literal(16),relay:z.literal(ZeroAddress),externalActionData:z.object({externalAddress:z.literal(ZeroAddress),externalActionId:z.literal('0'),externalActionMetadata:z.literal('0x')}).strict(),hookData:z.object({preHookContract:z.literal(ZeroAddress),postHookContract:z.literal(ZeroAddress),preHookMetadata:z.literal('0x00'),postHookMetadata:z.literal('0x00')}).strict(),originalSender:address,extraData:z.literal('0x')}).strict(),
 commitmentValidationData:z.object({tokenAddresses:z.tuple([address]),inAmounts:matrix,inTimeStamps:matrix,inCommitments:matrix,inNullifiers:matrix,proof:solidityProofSchema}).strict(),
}).strict()}).strict();
export type OwnedSelfHinkalProofBundle=z.infer<typeof proofBundle>;
const negativeAmount=z.string().regex(/^-[1-9][0-9]{0,38}$/);
const withdrawalPayload=proofBundle.shape.payload.extend({
 dimData:proofBundle.shape.payload.shape.dimData.extend({outputAmount:z.literal(1)}).strict(),
 circomData:proofBundle.shape.payload.shape.circomData.extend({
  amountChanges:z.tuple([negativeAmount]),outCommitments:z.tuple([z.tuple([field])]),
  encryptedOutputs:z.tuple([z.tuple([cipher])]),slippageValues:z.tuple([negativeAmount]),
  feeStructure:proofBundle.shape.payload.shape.circomData.shape.feeStructure.extend({feeToken:z.literal(ZeroAddress)}).strict(),
  publicSignalCount:z.literal(15),
  externalActionData:proofBundle.shape.payload.shape.circomData.shape.externalActionData.extend({externalAddress:address}).strict(),
 }).strict(),
}).strict();
const withdrawalBundle=proofBundle.extend({
 kind:z.literal('drivekey-owned-self-hinkal-withdrawal-local-proof'),mainPublicSignals:z.array(field).length(15),payload:withdrawalPayload,
}).strict();
export type OwnedSelfHinkalWithdrawalProofBundle=z.infer<typeof withdrawalBundle>;
const zero=z.literal('0'),twoTokens=z.tuple([address,address]);
const swapRows=z.tuple([z.tuple([field,field]),z.tuple([zero,zero])]);
const swapPayload=withdrawalPayload.extend({
 dimData:withdrawalPayload.shape.dimData.extend({tokenNumber:z.literal(2)}).strict(),
 circomData:withdrawalPayload.shape.circomData.extend({
  erc20TokenAddresses:twoTokens,amountChanges:z.tuple([negativeAmount,zero]),
  inputNullifiers:swapRows,outCommitments:z.tuple([z.tuple([field]),z.tuple([zero])]),
  encryptedOutputs:z.tuple([z.tuple([cipher]),z.tuple([cipher])]),
  onChainCreation:z.tuple([z.literal(false),z.literal(true)]),
  slippageValues:z.tuple([negativeAmount,hinkalGrossInputUnitsSchema]),
  feeStructure:proofBundle.shape.payload.shape.circomData.shape.feeStructure,
  publicSignalCount:z.literal(20),
  externalActionData:z.object({externalAddress:address,externalActionId:z.literal(OWNED_SELF_SWAP_ACTION_ID),
   externalActionMetadata:z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/).max(32770)}).strict(),
 }).strict(),
 commitmentValidationData:withdrawalPayload.shape.commitmentValidationData.extend({
  tokenAddresses:twoTokens,inAmounts:swapRows,inTimeStamps:swapRows,inCommitments:swapRows,inNullifiers:swapRows,
 }).strict(),
}).strict();
const swapBundle=proofBundle.extend({kind:z.literal('drivekey-owned-self-hinkal-swap-local-proof'),
 mainPublicSignals:z.array(field).length(20),commitmentPublicSignals:z.array(field).length(10),payload:swapPayload,
}).strict();
export type OwnedSelfHinkalSwapProofBundle=z.infer<typeof swapBundle>;
const same=(a:unknown,b:unknown)=>qualificationDigest(a)===qualificationDigest(b);
export async function validateOwnedSelfHinkalProofBundle(input:unknown,requestInput:unknown,responseInput:unknown,pub:[string,string],nowMs=Date.now()){
 const bundle=proofBundle.parse(input),r=ownedSelfHinkalPaymentResponseSchema.parse(responseInput),signedAt=Date.parse(r.signedAt);
 if(!Number.isSafeInteger(nowMs)||bundle.generatedAtMs>nowMs||signedAt>bundle.generatedAtMs)throw Error('Self proof generation clock differs.');
 const reviewed=await reviewOwnedSelfHinkalPayment(requestInput,bundle.generatedAtMs),q=reviewed.request,d=bundle.payload.circomData,cv=bundle.payload.commitmentValidationData,s=d.stealthAddressStructure;
 if(!HINKAL_RELEASE_POLICY||bundle.fingerprint!==ownedSelfHinkalPaymentFingerprint(q)||!same(bundle.fork,q.fork)||d.originalSender!==q.owner||d.erc20TokenAddresses[0]!==q.intent.token||d.feeStructure.feeToken!==q.intent.token||d.rootHashHinkal!==q.selection.rootHash||d.rootHashHinkalIndex!==q.selection.rootIndex||
    BigInt(d.timeStamp)<BigInt(Math.floor(q.intent.createdAtMs/1000))||BigInt(d.timeStamp)>BigInt(Math.floor(bundle.generatedAtMs/1000))||q.selection.notes.some(n=>BigInt(n.timestamp)>BigInt(d.timeStamp))||
    !same({a:bundle.payload.a,b:bundle.payload.b,c:bundle.payload.c},bundle.main)||!same(cv.proof,bundle.commitment)||!same(cv.tokenAddresses,d.erc20TokenAddresses))
  throw Error('Self proof request, source, token, clock or transport differs.');
 const pad=(values:string[])=>values.length===1?[values[0],'0']:values;
 const commitments=pad(q.selection.notes.map(n=>n.commitment)),nullifiers=pad(q.selection.notes.map(n=>n.nullifier));
 if(!same(cv.inAmounts,[pad(q.selection.notes.map(n=>n.amount))])||!same(cv.inTimeStamps,[pad(q.selection.notes.map(n=>n.timestamp))])||!same(cv.inCommitments,[commitments])||!same(cv.inNullifiers,[nullifiers])||!same(d.inputNullifiers,[nullifiers])||
    !same(bundle.commitmentPublicSignals,[BigInt(q.intent.token).toString(),...commitments,...nullifiers]))throw Error('Self commitment proof differs from exact selected notes.');
 const message=(await hashHinkalFields([BigInt(ownedSelfHinkalMessageSeed(q))])).toString();
 const calldataHash=computeHinkalEvmCalldataHash({publicSignalCount:16,relay:ZeroAddress,message,externalAddress:ZeroAddress,externalActionId:'0',externalActionMetadata:'0x',slippageValues:['0'],encryptedOutputs:d.encryptedOutputs,onChainEncryptedOutput:d.onChainEncryptedOutput,onChainCreation:[false],fee:{token:q.intent.token,flat:'0',variableRate:'0'},originalSender:q.owner}).toString();
 const spendingHash=computeHinkalEvmSpendingHash({chainId:1,verifyingContract:HINKAL_RELEASE_POLICY.payment.hinkalContract,rootHashHinkal:d.rootHashHinkal,erc20TokenAddresses:[q.intent.token],amountChanges:['0'],outTimeStamp:d.timeStamp,inNullifiers:d.inputNullifiers,outCommitments:d.outCommitments,calldataHash,message,outH1Ax:s.H1x,outH1Ay:s.H1y,H0Ax:s.H0x,H0Ay:s.H0y}).toString();
 if(d.emporiumMessage!==message||d.calldataHash!==calldataHash||r.signedMessageHash!==spendingHash||!same(bundle.mainPublicSignals,[s.H1x,s.H1y,s.stealthAddress,message,d.rootHashHinkal,spendingHash,BigInt(q.intent.token).toString(),'0',...nullifiers,d.timeStamp,...d.outCommitments[0],calldataHash,s.H0x,s.H0y]))throw Error('Self public proof signals differ from the signed request.');
 const recipient=await parseHinkalPrivateRecipient(q.intent.recipientInfo),expected=await deriveHinkalRecipientCommitment({amount:q.intent.recipientAmount,token:q.intent.token,timestamp:d.timeStamp,stealthAddress:recipient.stealthAddress});
 if(d.outCommitments[0][1]!==expected||(reviewed.ownChange==='0')!==(d.outCommitments[0][0]==='0')||d.outCommitments[0].some(c=>c!=='0'&&commitments.includes(c))||d.outCommitments[0][0]===d.outCommitments[0][1])throw Error('Self output commitments differ or alias selected notes.');
 await verifyOwnedSelfHinkalPaymentResponse(q,r,pub,spendingHash,bundle.generatedAtMs);
 return{bundle,response:r,historicalOnly:true as const,exactRequestAndSpendingSignatureVerified:true as const,pairingsVerified:false as const,liveAuthorityRestored:false as const,mainnetAuthority:false as const};
}

/** Validate public withdrawal media against the approved request before pairing or signing gas. */
export async function validateOwnedSelfHinkalWithdrawalProofBundle(
 input:unknown,requestInput:unknown,responseInput:unknown,pub:[string,string],nowMs=Date.now(),
) {
 const bundle=withdrawalBundle.parse(input);
 const response=ownedSelfHinkalWithdrawalResponseSchema.parse(responseInput);
 if(!Number.isSafeInteger(nowMs)||bundle.generatedAtMs>nowMs||Date.parse(response.signedAt)>bundle.generatedAtMs) {
  throw Error('Self withdrawal proof generation clock differs.');
 }
 const review=reviewOwnedSelfHinkalWithdrawal(requestInput,bundle.generatedAtMs);
 const {request}=review;
 const {intent,selection,owner}=request;
 const {circomData:data,commitmentValidationData:notes}=bundle.payload;
 const stealth=data.stealthAddressStructure;
 const amount=BigInt(intent.recipientAmount);
 const debit=(-amount).toString();
 if(!HINKAL_RELEASE_POLICY||bundle.fingerprint!==review.fingerprint||!same(bundle.fork,request.fork)||
    data.originalSender!==owner||data.externalActionData.externalAddress!==owner||data.erc20TokenAddresses[0]!==intent.token||
    data.amountChanges[0]!==debit||data.slippageValues[0]!==debit||
    data.rootHashHinkal!==selection.rootHash||data.rootHashHinkalIndex!==selection.rootIndex||
    BigInt(data.timeStamp)<BigInt(Math.floor(intent.createdAtMs/1000))||
    BigInt(data.timeStamp)>BigInt(Math.floor(bundle.generatedAtMs/1000))||
    selection.notes.some(note=>BigInt(note.timestamp)>BigInt(data.timeStamp))||
    !same({a:bundle.payload.a,b:bundle.payload.b,c:bundle.payload.c},bundle.main)||
    !same(notes.proof,bundle.commitment)||!same(notes.tokenAddresses,data.erc20TokenAddresses)) {
  throw Error('Self withdrawal proof differs from the approved source, public delivery or transport.');
 }
 const pad=(values:string[])=>values.length===1?[values[0],'0']:values;
 const commitments=pad(selection.notes.map(note=>note.commitment));
 const nullifiers=pad(selection.notes.map(note=>note.nullifier));
 const token=BigInt(intent.token).toString();
 if(!same(notes.inAmounts,[pad(selection.notes.map(note=>note.amount))])||
    !same(notes.inTimeStamps,[pad(selection.notes.map(note=>note.timestamp))])||
    !same(notes.inCommitments,[commitments])||!same(notes.inNullifiers,[nullifiers])||
    !same(data.inputNullifiers,[nullifiers])||!same(bundle.commitmentPublicSignals,[token,...commitments,...nullifiers])) {
  throw Error('Self withdrawal commitment proof differs from the exact selected notes.');
 }
 const change=data.outCommitments[0][0];
 if((review.ownChange==='0')!==(change==='0')||change!=='0'&&commitments.includes(change)) {
  throw Error('Self withdrawal change differs or aliases an input.');
 }
 const message=(await hashHinkalFields([BigInt(ownedSelfHinkalWithdrawalMessageSeed(review.fingerprint))])).toString();
 const calldataHash=computeHinkalEvmCalldataHash({
  publicSignalCount:15,relay:ZeroAddress,message,externalAddress:owner,externalActionId:'0',externalActionMetadata:'0x',
  slippageValues:[debit],encryptedOutputs:data.encryptedOutputs,onChainEncryptedOutput:data.onChainEncryptedOutput,
  onChainCreation:[false],fee:{token:ZeroAddress,flat:'0',variableRate:'0'},originalSender:owner,
 }).toString();
 const fieldAmount=(HINKAL_FIELD-amount).toString();
 const spendingHash=computeHinkalEvmSpendingHash({
  chainId:1,verifyingContract:HINKAL_RELEASE_POLICY.payment.hinkalContract,rootHashHinkal:data.rootHashHinkal,
  erc20TokenAddresses:[intent.token],amountChanges:[fieldAmount],outTimeStamp:data.timeStamp,
  inNullifiers:data.inputNullifiers,outCommitments:data.outCommitments,calldataHash,message,
  outH1Ax:stealth.H1x,outH1Ay:stealth.H1y,H0Ax:stealth.H0x,H0Ay:stealth.H0y,
 }).toString();
 const signals=[stealth.H1x,stealth.H1y,stealth.stealthAddress,message,data.rootHashHinkal,spendingHash,token,fieldAmount,
  ...nullifiers,data.timeStamp,change,calldataHash,stealth.H0x,stealth.H0y];
 if(data.emporiumMessage!==message||data.calldataHash!==calldataHash||!same(bundle.mainPublicSignals,signals)) {
  throw Error('Self withdrawal public proof signals differ from the signed request.');
 }
 await verifyOwnedSelfHinkalWithdrawalResponse(request,response,pub,spendingHash,bundle.generatedAtMs);
 return {bundle,response,historicalOnly:true as const,exactRequestAndSpendingSignatureVerified:true as const,
  pairingsVerified:false as const,liveAuthorityRestored:false as const,mainnetAuthority:false as const};
}

export async function validateOwnedSelfHinkalSwapProofBundle(
 input:unknown,requestInput:unknown,responseInput:unknown,pub:[string,string],nowMs=Date.now(),
){
 const bundle=swapBundle.parse(input),response=ownedSelfHinkalSwapResponseSchema.parse(responseInput);
 if(!Number.isSafeInteger(nowMs)||bundle.generatedAtMs>nowMs||Date.parse(response.signedAt)>bundle.generatedAtMs)
  throw Error('Self swap proof generation clock differs.');
 const review=reviewOwnedSelfHinkalSwap(requestInput,bundle.generatedAtMs),{request,tokens}=review;
 const {intent,selection,owner}=request,{circomData:data,commitmentValidationData:notes}=bundle.payload;
 const {stealthAddressStructure:stealth,externalActionData:external}=data;
 const amount=BigInt(intent.inputAmountUnits),debit=(-amount).toString();
 if(bundle.fingerprint!==review.fingerprint||!same(bundle.fork,request.fork)||data.originalSender!==owner||
    !same(data.erc20TokenAddresses,tokens)||!same(notes.tokenAddresses,tokens)||data.feeStructure.feeToken!==tokens[0]||
    external.externalAddress!==review.adapter||external.externalActionMetadata!==intent.routeData||data.amountChanges[0]!==debit||
    !same(data.slippageValues,[debit,intent.minimumOutputUnits])||
    data.rootHashHinkal!==selection.rootHash||data.rootHashHinkalIndex!==selection.rootIndex||
    BigInt(data.timeStamp)<BigInt(Math.floor(intent.createdAtMs/1000))||
    BigInt(data.timeStamp)>BigInt(Math.floor(bundle.generatedAtMs/1000))||selection.notes.some(note=>BigInt(note.timestamp)>BigInt(data.timeStamp))||
    !same({a:bundle.payload.a,b:bundle.payload.b,c:bundle.payload.c},bundle.main)||!same(notes.proof,bundle.commitment))
  throw Error('Self swap proof differs from the approved source, route or transport.');
 const pad=(values:string[])=>values.length===1?[values[0],'0']:values;
 const commitments=pad(selection.notes.map(note=>note.commitment)),nullifiers=pad(selection.notes.map(note=>note.nullifier));
 const tokenFields=tokens.map(token=>BigInt(token).toString());
 if(!same(notes.inAmounts[0],pad(selection.notes.map(note=>note.amount)))||
    !same(notes.inTimeStamps[0],pad(selection.notes.map(note=>note.timestamp)))||
    !same(notes.inCommitments[0],commitments)||!same(notes.inNullifiers[0],nullifiers)||!same(data.inputNullifiers[0],nullifiers)||
    !same(bundle.commitmentPublicSignals,[...tokenFields,...notes.inCommitments.flat(),...data.inputNullifiers.flat()]))
  throw Error('Self swap commitment proof differs from the exact selected notes.');
 const change=data.outCommitments[0][0];
 if((review.ownChange==='0')!==(change==='0')||change!=='0'&&commitments.includes(change))
  throw Error('Self swap change differs or aliases an input.');
 const message=(await hashHinkalFields([BigInt(ownedSelfSwapMessageSeed(review.fingerprint))])).toString();
 const calldataHash=computeHinkalEvmCalldataHash({
  publicSignalCount:20,relay:ZeroAddress,message,externalAddress:review.adapter,externalActionId:OWNED_SELF_SWAP_ACTION_ID,
  externalActionMetadata:intent.routeData,slippageValues:[debit,intent.minimumOutputUnits],encryptedOutputs:data.encryptedOutputs,
  onChainEncryptedOutput:data.onChainEncryptedOutput,onChainCreation:[false,true],fee:{token:tokens[0],flat:'0',variableRate:'0'},originalSender:owner,
 }).toString();
 const amounts=[(HINKAL_FIELD-amount).toString(),'0'];
 const spendingHash=computeHinkalEvmSpendingHash({
  chainId:1,verifyingContract:review.contract,rootHashHinkal:data.rootHashHinkal,erc20TokenAddresses:tokens,amountChanges:amounts,
  outTimeStamp:data.timeStamp,inNullifiers:data.inputNullifiers,outCommitments:data.outCommitments,calldataHash,message,
  outH1Ax:stealth.H1x,outH1Ay:stealth.H1y,H0Ax:stealth.H0x,H0Ay:stealth.H0y,
 }).toString();
 const signals=[stealth.H1x,stealth.H1y,stealth.stealthAddress,message,data.rootHashHinkal,spendingHash,...tokenFields,
  ...amounts,...data.inputNullifiers.flat(),data.timeStamp,change,'0',calldataHash,stealth.H0x,stealth.H0y];
 if(data.emporiumMessage!==message||data.calldataHash!==calldataHash||!same(bundle.mainPublicSignals,signals))
  throw Error('Self swap public proof signals differ from the signed request.');
 await verifyOwnedSelfHinkalSwapResponse(request,response,pub,spendingHash,bundle.generatedAtMs);
 return {bundle,response,historicalOnly:true as const,exactRequestAndSpendingSignatureVerified:true as const,
  pairingsVerified:false as const,liveAuthorityRestored:false as const,mainnetAuthority:false as const};
}
