// Owner-private preparation data for the explicitly approved, never-funded
// local-fork Self test. No enclave envelope, Original issuer or send cap exists.
import {z} from 'zod';
import {ZeroAddress,getAddress,toBeHex,toUtf8Bytes} from 'ethers';
import {hinkalDepositForkSchema,assertHinkalDepositPreparationAudience} from './hinkal-deposit-audience';
import {hinkalPaymentIntentV2Schema} from './hinkal-payment-review';
import {HINKAL_RELEASE_POLICY} from './hinkal-release-policy';
import {HINKAL_FIELD,computeHinkalEvmCalldataHash,computeHinkalEvmSpendingHash,type HinkalEvmSpendingPreimage} from './hinkal-evm-commitments';
import {deriveHinkalOwnedNote,deriveHinkalRecipientCommitment,deriveHinkalStealthH1,hashHinkalFields} from './hinkal-note-crypto';
import {createHinkalReceivingAddress} from './hinkal-receiving-address';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {sealHinkalProtocolMessage} from './hinkal-protocol-ciphertext';
import {checkHinkalJoblessWitness,type HinkalJoblessCapsule} from './hinkal-jobless-proof';
import {qualificationDigest} from './qualification-budget';
import {verifyHinkalDepositCiphertext} from './hinkal-deposit-ciphertext';
import {verifyHinkalOwnedNoteCiphertext} from './hinkal-owned-change-ciphertext';
import {getHinkalCrypto} from './hinkal-crypto-runtime';

const field=z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(v=>BigInt(v)<HINKAL_FIELD),positive=field.refine(v=>BigInt(v)>0n);
const uint=z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(v=>BigInt(v)<2n**256n),hash=z.string().regex(/^0x[0-9a-f]{64}$/),height=z.string().regex(/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/);
const note=z.object({amount:positive,timestamp:field,H0:z.tuple([field,field]),commitment:positive,nullifier:positive,
 siblings:z.array(field).length(25),sides:z.array(z.enum(['0','1'])).length(25)}).strict();
export const ownedSelfHinkalPaymentRequestSchema=z.object({
 kind:z.literal('drivekey-owned-self-hinkal-payment'),version:z.literal(1),chainId:z.literal(1),mode:z.literal('Self'),mainnetAuthority:z.literal(false),
 requestId:z.string().uuid(),deviceId:z.string().uuid(),accountId:hash,owner:z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress),
 fork:hinkalDepositForkSchema,intent:hinkalPaymentIntentV2Schema,
 selection:z.object({rootHash:positive,rootIndex:uint,blockHash:hash,blockNumber:height,blockTimestamp:height,notes:z.array(note).min(1).max(2)}).strict(),
}).strict();
export type OwnedSelfHinkalPaymentRequest=z.infer<typeof ownedSelfHinkalPaymentRequestSchema>;
const cipher=z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/).max(2050);
export const ownedSelfHinkalConstructionSchema=z.object({
 changeRecipientInfo:z.string().max(512),transactionRecipientInfo:z.string().max(512),messageSeed:positive,outTimeStamp:field,
 encryptedOutputs:z.tuple([cipher,cipher]),onChainEncryptedOutput:cipher,
}).strict();
export type OwnedSelfHinkalConstruction=z.infer<typeof ownedSelfHinkalConstructionSchema>;
export const ownedSelfHinkalRecoverySchema=z.object({kind:z.literal('drivekey-owned-self-hinkal-recovery'),version:z.literal(1),requestSHA256:z.string().regex(/^[0-9a-f]{64}$/),accountSHA256:z.string().regex(/^[0-9a-f]{64}$/),fingerprint:hash}).strict();
export const ownedSelfHinkalPaymentResponseSchema=z.object({
 kind:z.literal('drivekey-owned-self-hinkal-payment-response'),version:z.literal(1),chainId:z.literal(1),mainnetAuthority:z.literal(false),
 requestId:z.string().uuid(),deviceId:z.string().uuid(),accountId:hash,owner:z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress),fork:hinkalDepositForkSchema,
 fingerprint:hash,signedMessageHash:field,signedAt:z.string().datetime(),spendingPublicKey:z.tuple([field,field]),eddsaSignature:z.object({R8:z.tuple([field,field]),S:field}).strict(),
}).strict();
export const ownedSelfHinkalPaymentFingerprint=(input:unknown)=>'0x'+qualificationDigest(['DriveKey owned fork Self payment v1',ownedSelfHinkalPaymentRequestSchema.parse(input)]);
// The proof's ordinary message signal also binds the disjoint request/fork
// domain. The request UUID and fresh output randomness remain independent.
export const ownedSelfHinkalMessageSeed=(input:unknown)=>(BigInt(ownedSelfHinkalPaymentFingerprint(input))%(2n**248n-1n)+1n).toString();
export async function verifyOwnedSelfHinkalPaymentResponse(requestInput:unknown,responseInput:unknown,pub:[string,string],signedMessageHash:string,nowMs=Date.now()){
 const q=(await reviewOwnedSelfHinkalPayment(requestInput,nowMs)).request,r=ownedSelfHinkalPaymentResponseSchema.parse(responseInput),at=Date.parse(r.signedAt);
 if(r.requestId!==q.requestId||r.deviceId!==q.deviceId||r.accountId!==q.accountId||r.owner!==q.owner||qualificationDigest(r.fork)!==qualificationDigest(q.fork)||r.fingerprint!==ownedSelfHinkalPaymentFingerprint(q)||r.signedMessageHash!==signedMessageHash||qualificationDigest(r.spendingPublicKey)!==qualificationDigest(pub)||at<q.intent.createdAtMs||at>=q.intent.expiresAtMs||at>nowMs)
  throw Error('Owned Self signature belongs to a different request, account or clock.');
 if(!(await getHinkalCrypto()).verify(BigInt(signedMessageHash),{R8:r.eddsaSignature.R8.map(BigInt) as [bigint,bigint],S:BigInt(r.eddsaSignature.S)},pub.map(BigInt) as [bigint,bigint]))throw Error('Invalid owned Self spending signature.');
 return r;
}
export async function reviewOwnedSelfHinkalPayment(input:unknown,nowMs=Date.now()){
 const q=ownedSelfHinkalPaymentRequestSchema.parse(input),i=q.intent,s=q.selection;
 assertHinkalDepositPreparationAudience(q.owner,{fork:q.fork,readerIdentities:['owned-anvil/'+q.fork.sessionId]});
 if(!Number.isSafeInteger(nowMs)||nowMs<i.createdAtMs||nowMs>=i.expiresAtMs||i.expiresAtMs<=i.createdAtMs||i.expiresAtMs-i.createdAtMs>600000||
    BigInt(s.blockNumber)<=BigInt(q.fork.upstreamAnchor.number)||BigInt(s.blockTimestamp)>BigInt(Math.floor(nowMs/1000))||
    s.notes.some(n=>BigInt(n.timestamp)>BigInt(s.blockTimestamp))||i.maximumTotalFee!=='0'||BigInt(i.recipientAmount)>BigInt(i.maximumTotalDebit))
  throw Error('Exact live unfunded Self payment terms and local observation required.');
 const selected=s.notes.reduce((n,v)=>n+BigInt(v.amount),0n),amount=BigInt(i.recipientAmount);
 if(selected>BigInt(i.maximumGrossSelectedInputUnits)||selected<amount||new Set(s.notes.map(n=>n.commitment)).size!==s.notes.length||new Set(s.notes.map(n=>n.nullifier)).size!==s.notes.length)
  throw Error('Self selected-note gross, balance or uniqueness differs.');
 await parseHinkalPrivateRecipient(i.recipientInfo);
 return{request:q,fingerprint:ownedSelfHinkalPaymentFingerprint(q),selectedGross:selected.toString(),recipientAmount:amount.toString(),ownChange:(selected-amount).toString(),relay:ZeroAddress,originalSender:q.owner,mainnetAuthority:false as const,financialAuthority:false as const};
}
export function sealOwnedSelfHinkalText(text:string,key:string){const bytes=toUtf8Bytes(text);try{return sealHinkalProtocolMessage(bytes,key);}finally{bytes.fill(0);}}
export function sealOwnedSelfHinkalNote(recipient:Awaited<ReturnType<typeof parseHinkalPrivateRecipient>>,token:string,amount:string,time:string){
 return sealOwnedSelfHinkalText([toBeHex(BigInt(amount)),token,toBeHex(BigInt(recipient.stealthAddress)),toBeHex(BigInt(time)),...recipient.H0.map(v=>toBeHex(BigInt(v))),recipient.encryptionPublicKey].join(''),recipient.encryptionPublicKey);
}

export async function buildOwnedSelfHinkalInputRows(
 notes:OwnedSelfHinkalPaymentRequest['selection']['notes'],token:string,
 paddingH0:readonly [string,string],view:bigint,pub:[string,string],
){
 const amounts=['0','0'],xs=[paddingH0[0],paddingH0[0]],ys=[paddingH0[1],paddingH0[1]],times=['0','0'],nullifiers=['0','0'];
 const siblings=Array.from({length:2},()=>Array<string>(25).fill('0'));
 const sides=Array.from({length:2},()=>Array<'0'|'1'>(25).fill('0'));
 for(const [index,n] of notes.entries()){
  const own=await deriveHinkalOwnedNote({amount:n.amount,token,timestamp:n.timestamp,H0:n.H0},view,pub);
  if(own.commitment!==n.commitment||own.nullifier!==n.nullifier)throw Error('Self selected note is not owned.');
  amounts[index]=n.amount;
  xs[index]=n.H0[0];
  ys[index]=n.H0[1];
  times[index]=n.timestamp;
  nullifiers[index]=n.nullifier;
  siblings[index]=n.siblings;
  sides[index]=n.sides;
 }
 return {amounts,xs,ys,times,nullifiers,siblings,sides};
}
/** Only the offline key worker calls this producer. Fresh protocol ciphertexts
 * are created there, so a hostile online preparer cannot supply an unreadable
 * foreign-recipient output for the wallet to sign. */
export async function createOwnedSelfHinkalConstruction(input:unknown,view:bigint,pub:[string,string],nowMs=Date.now()){
 const review=await reviewOwnedSelfHinkalPayment(input,nowMs),q=review.request,change=await createHinkalReceivingAddress(view,pub),transaction=await createHinkalReceivingAddress(view,pub),recipient=await parseHinkalPrivateRecipient(q.intent.recipientInfo),time=String(Math.floor(nowMs/1000));
 return ownedSelfHinkalConstructionSchema.parse({changeRecipientInfo:change.recipientInfo,transactionRecipientInfo:transaction.recipientInfo,messageSeed:ownedSelfHinkalMessageSeed(q),outTimeStamp:time,
  encryptedOutputs:[sealOwnedSelfHinkalNote(change,q.intent.token,review.ownChange,time),sealOwnedSelfHinkalNote(recipient,q.intent.token,review.recipientAmount,time)],
  onChainEncryptedOutput:sealOwnedSelfHinkalText(transaction.encryptionPublicKey+toBeHex(BigInt(transaction.stealthAddress)),transaction.encryptionPublicKey)});
}
/** Rebuild the same statement in the view/witness-only prover. Merkle paths,
 * ownership, value conservation and every hashed public field are rechecked.
 * The returned capsule contains a viewing/nullifying key: internal IPC ONLY. */
export async function prepareOwnedSelfHinkalPayment(input:unknown,constructionInput:unknown,view:bigint,pub:[string,string],nowMs=Date.now()){
 const review=await reviewOwnedSelfHinkalPayment(input,nowMs),q=review.request,c=ownedSelfHinkalConstructionSchema.parse(constructionInput),change=await parseHinkalPrivateRecipient(c.changeRecipientInfo),transaction=await parseHinkalPrivateRecipient(c.transactionRecipientInfo),recipient=await parseHinkalPrivateRecipient(q.intent.recipientInfo);
 if(!HINKAL_RELEASE_POLICY||c.messageSeed!==ownedSelfHinkalMessageSeed(q)||BigInt(c.outTimeStamp)>BigInt(Math.floor(nowMs/1000))||BigInt(c.outTimeStamp)<BigInt(Math.floor(q.intent.createdAtMs/1000))||q.selection.notes.some(n=>BigInt(n.timestamp)>BigInt(c.outTimeStamp)))throw Error('Self request-bound message, output timestamp or pinned Main differs.');
 for(const r of [change,transaction]){
  const own=await deriveHinkalOwnedNote({amount:'1',token:q.intent.token,timestamp:'0',H0:r.H0},view,pub),H1=await deriveHinkalStealthH1(r.H0,view);
  if(own.stealthAddress!==r.stealthAddress||qualificationDigest(H1)!==qualificationDigest(r.H1))throw Error('Self change or transaction identity is not owned.');
 }
 await verifyHinkalDepositCiphertext({encrypted:c.onChainEncryptedOutput,recipientInfo:transaction.recipientInfo,nullifyingKey:view,spendingPublicKey:pub});
 await verifyHinkalOwnedNoteCiphertext({encrypted:c.encryptedOutputs[0],note:{token:q.intent.token,amount:review.ownChange,timestamp:c.outTimeStamp,H0:change.H0},nullifyingKey:view,spendingPublicKey:pub});
 const recipientOwn=await deriveHinkalOwnedNote({amount:review.recipientAmount,token:q.intent.token,timestamp:c.outTimeStamp,H0:recipient.H0},view,pub),recipientH1=await deriveHinkalStealthH1(recipient.H0,view);
 if(recipientOwn.stealthAddress===recipient.stealthAddress&&qualificationDigest(recipientH1)===qualificationDigest(recipient.H1))
  await verifyHinkalOwnedNoteCiphertext({encrypted:c.encryptedOutputs[1],note:{token:q.intent.token,amount:review.recipientAmount,timestamp:c.outTimeStamp,H0:recipient.H0},nullifyingKey:view,spendingPublicKey:pub});
 const notes=q.selection.notes;
 const {amounts,xs,ys,times,nullifiers,siblings,sides}=await buildOwnedSelfHinkalInputRows(notes,q.intent.token,transaction.H0,view,pub);
 const changeCommitment=review.ownChange==='0'?'0':await deriveHinkalRecipientCommitment({amount:review.ownChange,token:q.intent.token,timestamp:c.outTimeStamp,stealthAddress:change.stealthAddress}),recipientCommitment=await deriveHinkalRecipientCommitment({amount:review.recipientAmount,token:q.intent.token,timestamp:c.outTimeStamp,stealthAddress:recipient.stealthAddress});
 if(changeCommitment!=='0'&&(changeCommitment===recipientCommitment||notes.some(n=>n.commitment===changeCommitment))||notes.some(n=>n.commitment===recipientCommitment))throw Error('Self output aliases a selected or another output note.');
 const message=(await hashHinkalFields([BigInt(c.messageSeed)])).toString(),calldataPreimage={publicSignalCount:16,relay:ZeroAddress,message,externalAddress:ZeroAddress,externalActionId:'0',externalActionMetadata:'0x',slippageValues:['0'],encryptedOutputs:[c.encryptedOutputs],onChainEncryptedOutput:c.onChainEncryptedOutput,onChainCreation:[false],fee:{token:q.intent.token,flat:'0',variableRate:'0'},originalSender:q.owner},calldataHash=computeHinkalEvmCalldataHash(calldataPreimage).toString();
 const publicPreimage:HinkalEvmSpendingPreimage={chainId:1,verifyingContract:HINKAL_RELEASE_POLICY.payment.hinkalContract,rootHashHinkal:q.selection.rootHash,erc20TokenAddresses:[q.intent.token],amountChanges:['0'],outTimeStamp:c.outTimeStamp,inNullifiers:[nullifiers],outCommitments:[[changeCommitment,recipientCommitment]],calldataHash,message,outH1Ax:transaction.H1[0],outH1Ay:transaction.H1[1],H0Ax:transaction.H0[0],H0Ay:transaction.H0[1]};
 const capsule:HinkalJoblessCapsule={kind:'hinkal-jobless-proof-capsule',version:1,createdAtMs:q.intent.createdAtMs,expiresAtMs:q.intent.expiresAtMs,publicPreimage,calldataPreimage,witness:{rootHashHinkal:q.selection.rootHash,spendingPublicKey:pub,nullifyingPrivateKey:view.toString(),erc20TokenAddresses:[BigInt(q.intent.token).toString()],amountChanges:['0'],inAmounts:[amounts],inH0Ax:[xs],inH0Ay:[ys],inTimeStamps:[times],inNullifiers:[nullifiers],inCommitmentSiblings:[siblings],inCommitmentSiblingSides:[sides],outAmounts:[[review.ownChange,review.recipientAmount]],outTimeStamp:c.outTimeStamp,outPublicKeys:[[change.stealthAddress,recipient.stealthAddress]],outCommitments:[[changeCommitment,recipientCommitment]],calldataHash,messageSeed:c.messageSeed,H0Ax:transaction.H0[0],H0Ay:transaction.H0[1],signedMessageHash:computeHinkalEvmSpendingHash(publicPreimage).toString()}};
 await checkHinkalJoblessWitness(capsule,nowMs);
 return{request:q,construction:c,capsule,rootIndex:q.selection.rootIndex,review,fingerprint:review.fingerprint,mainnetAuthority:false as const,financialAuthority:false as const};
}
