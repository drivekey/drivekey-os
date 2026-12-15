import {getAddress, toBeHex, ZeroAddress} from 'ethers';
import {z} from 'zod';
import {assertHinkalDepositPreparationAudience} from './hinkal-deposit-audience';
import {getHinkalCrypto} from './hinkal-crypto-runtime';
import {verifyHinkalDepositCiphertext} from './hinkal-deposit-ciphertext';
import {computeHinkalEvmCalldataHash, computeHinkalEvmSpendingHash, HINKAL_FIELD, type HinkalEvmSpendingPreimage} from './hinkal-evm-commitments';
import {checkHinkalJoblessWitness, type HinkalJoblessCapsule} from './hinkal-jobless-proof';
import {deriveHinkalRecipientCommitment, hashHinkalFields} from './hinkal-note-crypto';
import {verifyHinkalOwnedNoteCiphertext} from './hinkal-owned-change-ciphertext';
import {buildOwnedSelfHinkalInputRows, ownedSelfHinkalConstructionSchema, ownedSelfHinkalPaymentRequestSchema, ownedSelfHinkalPaymentResponseSchema, sealOwnedSelfHinkalNote, sealOwnedSelfHinkalText} from './hinkal-owned-self-payment';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {createHinkalReceivingAddress} from './hinkal-receiving-address';
import {HINKAL_RELEASE_POLICY} from './hinkal-release-policy';
import {hinkalWithdrawalIntentV2Schema} from './hinkal-withdrawal-review';
import {qualificationDigest} from './qualification-budget';

const intentSchema = hinkalWithdrawalIntentV2Schema.omit({maximumFlatFee:true}).extend({
 kind:z.literal('hinkal-owned-self-withdrawal-review'),
 version:z.literal(1),
 maximumTotalFee:z.literal('0'),
}).strict();

export const ownedSelfHinkalWithdrawalRequestSchema = ownedSelfHinkalPaymentRequestSchema.extend({
 kind:z.literal('drivekey-owned-self-hinkal-withdrawal'),
 intent:intentSchema,
}).strict();
export type OwnedSelfHinkalWithdrawalRequest = z.infer<typeof ownedSelfHinkalWithdrawalRequestSchema>;

export const ownedSelfHinkalWithdrawalResponseSchema = ownedSelfHinkalPaymentResponseSchema.extend({
 kind:z.literal('drivekey-owned-self-hinkal-withdrawal-response'),
}).strict();

const constructionSchema = ownedSelfHinkalConstructionSchema.omit({encryptedOutputs:true}).extend({
 encryptedOutput:z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/).max(2050),
}).strict();

function withdrawalFingerprint(request:OwnedSelfHinkalWithdrawalRequest) {
 return '0x'+qualificationDigest(['DriveKey owned fork Self withdrawal v1',request]);
}

export const ownedSelfHinkalWithdrawalFingerprint=(input:unknown)=>withdrawalFingerprint(ownedSelfHinkalWithdrawalRequestSchema.parse(input));

export function reviewOwnedSelfHinkalWithdrawal(input:unknown, nowMs=Date.now()) {
 const request=ownedSelfHinkalWithdrawalRequestSchema.parse(input);
 const {intent,selection,owner,fork}=request;
 assertHinkalDepositPreparationAudience(owner,{fork,readerIdentities:['owned-anvil/'+fork.sessionId]});
 if(intent.recipient!==getAddress(owner))throw Error('Self withdrawal must return to the disposable source wallet.');
 if(!Number.isSafeInteger(nowMs)||nowMs<intent.createdAtMs||nowMs>=intent.expiresAtMs||
    intent.expiresAtMs-intent.createdAtMs>600000||BigInt(selection.blockNumber)<=BigInt(fork.upstreamAnchor.number)||
    BigInt(selection.blockTimestamp)>BigInt(Math.floor(nowMs/1000))||
    selection.notes.some(note=>BigInt(note.timestamp)>BigInt(selection.blockTimestamp))) {
  throw Error('Self withdrawal requires a live approval and a local fork observation.');
 }
 const amount=BigInt(intent.recipientAmount);
 const selected=selection.notes.reduce((sum,note)=>sum+BigInt(note.amount),0n);
 if(amount>BigInt(intent.maximumTotalDebit)||selected<amount||selected>BigInt(intent.maximumGrossSelectedInputUnits)||
    new Set(selection.notes.map(note=>note.commitment)).size!==selection.notes.length||
    new Set(selection.notes.map(note=>note.nullifier)).size!==selection.notes.length) {
  throw Error('Self withdrawal selected notes, debit or change exceed the approval.');
 }
 return {request,fingerprint:withdrawalFingerprint(request),selectedGross:selected.toString(),recipientAmount:amount.toString(),ownChange:(selected-amount).toString(),
  recipient:owner,relay:ZeroAddress,mainnetAuthority:false as const,financialAuthority:false as const};
}

export function ownedSelfHinkalWithdrawalMessageSeed(fingerprint:string) {
 return (BigInt(fingerprint)%(2n**248n-1n)+1n).toString();
}

export async function verifyOwnedSelfHinkalWithdrawalResponse(
 requestInput:unknown, responseInput:unknown, pub:[string,string], signedMessageHash:string, nowMs=Date.now(),
) {
 const {request,fingerprint}=reviewOwnedSelfHinkalWithdrawal(requestInput,nowMs);
 const response=ownedSelfHinkalWithdrawalResponseSchema.parse(responseInput);
 const signedAt=Date.parse(response.signedAt);
 if(response.requestId!==request.requestId||response.deviceId!==request.deviceId||response.accountId!==request.accountId||
    response.owner!==request.owner||qualificationDigest(response.fork)!==qualificationDigest(request.fork)||
    response.fingerprint!==fingerprint||response.signedMessageHash!==signedMessageHash||
    qualificationDigest(response.spendingPublicKey)!==qualificationDigest(pub)||!Number.isSafeInteger(signedAt)||
    signedAt<request.intent.createdAtMs||signedAt>=request.intent.expiresAtMs||signedAt>nowMs) {
  throw Error('Self withdrawal signature differs from the exact request, account or clock.');
 }
 const crypto=await getHinkalCrypto();
 const signature={R8:response.eddsaSignature.R8.map(BigInt) as [bigint,bigint],S:BigInt(response.eddsaSignature.S)};
 if(!crypto.verify(BigInt(signedMessageHash),signature,pub.map(BigInt) as [bigint,bigint])) {
  throw Error('Invalid Self withdrawal spending signature.');
 }
 return response;
}

export async function createOwnedSelfHinkalWithdrawalConstruction(input:unknown, view:bigint, pub:[string,string], nowMs=Date.now()) {
 const review=reviewOwnedSelfHinkalWithdrawal(input,nowMs);
 const change=await createHinkalReceivingAddress(view,pub);
 const transaction=await createHinkalReceivingAddress(view,pub);
 const timestamp=String(Math.floor(nowMs/1000));
 return constructionSchema.parse({
  changeRecipientInfo:change.recipientInfo,
  transactionRecipientInfo:transaction.recipientInfo,
  messageSeed:ownedSelfHinkalWithdrawalMessageSeed(review.fingerprint),
  outTimeStamp:timestamp,
  encryptedOutput:sealOwnedSelfHinkalNote(change,review.request.intent.token,review.ownChange,timestamp),
  onChainEncryptedOutput:sealOwnedSelfHinkalText(transaction.encryptionPublicKey+toBeHex(BigInt(transaction.stealthAddress)),transaction.encryptionPublicKey),
 });
}

/** Builds the official 1x2x1 Self withdrawal statement for the offline prover. */
export async function prepareOwnedSelfHinkalWithdrawal(input:unknown, constructionInput:unknown, view:bigint, pub:[string,string], nowMs=Date.now()) {
 const review=reviewOwnedSelfHinkalWithdrawal(input,nowMs);
 const {request}=review;
 const {intent,selection,owner}=request;
 const construction=constructionSchema.parse(constructionInput);
 const timestamp=BigInt(construction.outTimeStamp);
 if(!HINKAL_RELEASE_POLICY||construction.messageSeed!==ownedSelfHinkalWithdrawalMessageSeed(review.fingerprint)||
    timestamp<BigInt(Math.floor(intent.createdAtMs/1000))||timestamp>BigInt(Math.floor(nowMs/1000))||
    selection.notes.some(note=>BigInt(note.timestamp)>timestamp)) {
  throw Error('Self withdrawal message, output timestamp or Main pin differs.');
 }
 const change=await parseHinkalPrivateRecipient(construction.changeRecipientInfo);
 const transaction=await parseHinkalPrivateRecipient(construction.transactionRecipientInfo);
 await verifyHinkalDepositCiphertext({encrypted:construction.onChainEncryptedOutput,recipientInfo:transaction.recipientInfo,
  nullifyingKey:view,spendingPublicKey:pub});
 const ownedChange=await verifyHinkalOwnedNoteCiphertext({encrypted:construction.encryptedOutput,
  note:{token:intent.token,amount:review.ownChange,timestamp:construction.outTimeStamp,H0:change.H0},
  nullifyingKey:view,spendingPublicKey:pub});
 const commitment=review.ownChange==='0'?'0':await deriveHinkalRecipientCommitment({amount:review.ownChange,token:intent.token,
  timestamp:construction.outTimeStamp,stealthAddress:change.stealthAddress});
 if(ownedChange.commitment!==commitment||commitment!=='0'&&selection.notes.some(note=>note.commitment===commitment)){
  throw Error('Self withdrawal change is foreign or aliases an input.');
 }
 const rows=await buildOwnedSelfHinkalInputRows(selection.notes,intent.token,transaction.H0,view,pub);
 const message=(await hashHinkalFields([BigInt(construction.messageSeed)])).toString();
 const amount=BigInt(intent.recipientAmount);
 const calldataPreimage={
  publicSignalCount:15,relay:ZeroAddress,message,externalAddress:owner,externalActionId:'0',externalActionMetadata:'0x',
  slippageValues:[(-amount).toString()],encryptedOutputs:[[construction.encryptedOutput]],
  onChainEncryptedOutput:construction.onChainEncryptedOutput,onChainCreation:[false],
  fee:{token:ZeroAddress,flat:'0',variableRate:'0'},originalSender:owner,
 };
 const calldataHash=computeHinkalEvmCalldataHash(calldataPreimage).toString();
 const publicPreimage:HinkalEvmSpendingPreimage={
  chainId:1,verifyingContract:HINKAL_RELEASE_POLICY.payment.hinkalContract,rootHashHinkal:selection.rootHash,
  erc20TokenAddresses:[intent.token],amountChanges:[(HINKAL_FIELD-amount).toString()],outTimeStamp:construction.outTimeStamp,
  inNullifiers:[rows.nullifiers],outCommitments:[[commitment]],calldataHash,message,
  outH1Ax:transaction.H1[0],outH1Ay:transaction.H1[1],H0Ax:transaction.H0[0],H0Ay:transaction.H0[1],
 };
 const capsule:HinkalJoblessCapsule={
  kind:'hinkal-jobless-proof-capsule',version:1,createdAtMs:intent.createdAtMs,expiresAtMs:intent.expiresAtMs,publicPreimage,calldataPreimage,
  witness:{
   rootHashHinkal:selection.rootHash,spendingPublicKey:pub,nullifyingPrivateKey:view.toString(),
   erc20TokenAddresses:[BigInt(intent.token).toString()],amountChanges:publicPreimage.amountChanges,
   inAmounts:[rows.amounts],inH0Ax:[rows.xs],inH0Ay:[rows.ys],inTimeStamps:[rows.times],inNullifiers:[rows.nullifiers],
   inCommitmentSiblings:[rows.siblings],inCommitmentSiblingSides:[rows.sides],
   outAmounts:[[review.ownChange]],outTimeStamp:construction.outTimeStamp,outPublicKeys:[[change.stealthAddress]],outCommitments:[[commitment]],
   calldataHash,messageSeed:construction.messageSeed,H0Ax:transaction.H0[0],H0Ay:transaction.H0[1],
   signedMessageHash:computeHinkalEvmSpendingHash(publicPreimage).toString(),
  },
 };
 await checkHinkalJoblessWitness(capsule,nowMs);
 return {request,construction,capsule,rootIndex:selection.rootIndex,review,fingerprint:review.fingerprint};
}
