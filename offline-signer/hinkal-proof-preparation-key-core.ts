// Strict JIT-less key process only. The spending seed never crosses IPC.
// The only private export is the exact view/witness capsule to the separately
// confined offline prover, never to media, a browser, diagnostics or a provider.
import {getAddress,getBytes} from 'ethers';
import {z} from 'zod';
import {networkInterfaces} from 'node:os';
import {HINKAL_RELEASE_POLICY} from '../core/hinkal-release-policy';
import {verifyHinkalAccount} from '../core/hinkal-account';
import {hinkalLocalProofFingerprint,parseHinkalLocalProofRequest} from '../core/hinkal-local-proof-request';
import {hinkalLocalProofRecoverySchema,openHinkalLocalProof} from '../core/hinkal-local-proof-storage';
import {qualificationDigest} from '../core/qualification-budget';
import {prepareHinkalJoblessPayment} from '../core/hinkal-jobless-payment-adapter';
import {prepareHinkalJoblessWithdrawal} from '../core/hinkal-jobless-withdrawal-adapter';
import {prepareHinkalJoblessSwap} from '../core/hinkal-jobless-swap-adapter';
import {inspectHinkalPaymentSelectedGross} from '../core/hinkal-payment-review';
import {inspectHinkalWithdrawalSelectedGross} from '../core/hinkal-withdrawal-review';
import {inspectHinkalPrivateSwapSelectedGross} from '../core/hinkal-private-swap-review';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession,HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';
import {reviewOwnedSelfHinkalPayment,createOwnedSelfHinkalConstruction,prepareOwnedSelfHinkalPayment,ownedSelfHinkalPaymentResponseSchema} from '../core/hinkal-owned-self-payment';
import {createOwnedSelfHinkalWithdrawalConstruction,ownedSelfHinkalWithdrawalResponseSchema,prepareOwnedSelfHinkalWithdrawal,reviewOwnedSelfHinkalWithdrawal} from '../core/hinkal-owned-self-withdrawal';
import {createOwnedSelfHinkalSwapConstruction,ownedSelfHinkalSwapResponseSchema,prepareOwnedSelfHinkalSwap,reviewOwnedSelfHinkalSwap} from '../core/hinkal-owned-self-swap';

const schema=z.object({kind:z.literal('drivekey-offline-hinkal-proof-preparation'),version:z.literal(1),
 request:z.unknown(),account:z.unknown(),recovery:z.unknown(),vault:z.unknown(),
 password:z.string().max(256),fingerprint:z.string().regex(/^0x[0-9a-f]{64}$/)}).strict();
function clearPrivate(value:unknown,seen=new Set<object>()){
 if(!value||typeof value!=='object'||seen.has(value))return;seen.add(value);
 if(value instanceof Uint8Array){value.fill(0);return;}
 for(const name of Object.keys(value)){const row=value as Record<string,unknown>;clearPrivate(row[name],seen);try{if(typeof row[name]==='string')row[name]='';else if(typeof row[name]==='bigint')row[name]=0n;}catch{}}
}
export async function prepareOfflineHinkalProof(input:unknown){
 if((input as {kind?:unknown})?.kind==='drivekey-offline-owned-self-hinkal-preparation')return prepareOfflineOwnedSelfHinkal(input);
 const command=schema.parse(structuredClone(input)),privateObjects:unknown[]=[command];
 let session:Awaited<ReturnType<typeof createHinkalSpendingSession>>|undefined,solSecret:Uint8Array|undefined;
 try{
  const policy=HINKAL_RELEASE_POLICY;if(!policy)throw Error('Fixed Hinkal signing policy required.');
  const request=parseHinkalLocalProofRequest(command.request),vault=multiVaultSchema.parse(command.vault),verified=await verifyHinkalAccount(command.account),account=verified.account,recovery=hinkalLocalProofRecoverySchema.parse(command.recovery);
  if(request.version!==2||request.owner!==account.owner||request.deviceId!==account.deviceId||request.owner!==getAddress(vault.public.evmAddress)||request.deviceId!==vault.public.deviceId||
   recovery.accountId!==verified.accountId||recovery.fingerprint!==command.fingerprint||!/^(0|[1-9][0-9]{0,77})$/.test(recovery.rootIndex)||BigInt(recovery.rootIndex)>=2n**256n)throw Error('Exact current vault, account and recovery required.');
  if(request.kind==='drivekey-hinkal-swap'&&request.expectedRequest.feeStructure.variableRate!=='0')throw Error('Private swap requires zero output-dependent fees.');
  const fingerprint=hinkalLocalProofFingerprint(request),started=Date.now(),mono=performance.now();
  const current=()=>{const now=Date.now(),steady=performance.now();if(fingerprint!==command.fingerprint||now<started||steady<mono||now-started>=90000||steady-mono>=90000||now<request.intent.createdAtMs||now>=request.intent.expiresAtMs)throw Error('Offline Hinkal proof approval changed or expired.');};current();
  // Enforce the gross ceiling before decrypting a spending vault.
  if(request.kind==='drivekey-hinkal-payment')await inspectHinkalPaymentSelectedGross({...request,policy:policy.payment});
  else if(request.kind==='drivekey-hinkal-withdrawal')inspectHinkalWithdrawalSelectedGross({...request,policy:policy.payment});
  else inspectHinkalPrivateSwapSelectedGross({...request,policy:policy.swap});current();
  const keys=await unlockMultiVault(vault,command.password),storage=Object.getOwnPropertyDescriptor(keys.sol,'_keypair')?.value,secret=storage&&Object.getOwnPropertyDescriptor(storage,'secretKey')?.value;
  if(!(secret instanceof Uint8Array)||secret.byteLength!==64)throw Error('Unsupported decrypted key storage.');solSecret=secret;
  if(getAddress(keys.evm.address)!==request.owner)throw Error('Unlocked Hinkal wallet differs.');current();
  session=await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)),request.owner);current();
  if(qualificationDigest(session.spendingPublicKey)!==qualificationDigest(account.spendingPublicKey))throw Error('Enrolled spending key differs from the vault.');
  const opened=await openHinkalLocalProof(recovery,request,verified.accountId,session.getNullifyingKey().toString());privateObjects.push(opened);current();
  const w=opened.capsule.witness,args={request,nullifyingKey:session.getNullifyingKey(),spendingPublicKey:session.spendingPublicKey,
   merkle:{rootHashHinkal:w.rootHashHinkal,rootHashHinkalIndex:opened.rootIndex,inCommitmentSiblings:w.inCommitmentSiblings,inCommitmentSiblingSides:w.inCommitmentSiblingSides}};
  const prepared=request.kind==='drivekey-hinkal-payment'?await prepareHinkalJoblessPayment({...args,policy:policy.payment}):request.kind==='drivekey-hinkal-withdrawal'?await prepareHinkalJoblessWithdrawal({...args,policy:policy.payment}):await prepareHinkalJoblessSwap({...args,policy:policy.swap});privateObjects.push(prepared);current();
  if(opened.rootIndex!==prepared.merkleRootIndex||qualificationDigest(opened.capsule)!==qualificationDigest(prepared.capsule))throw Error('Saved recovery differs from the exact verified witness.');
  const eddsaSignature=session.signVerifiedHash(BigInt(prepared.capsule.witness.signedMessageHash));current();
  const response={kind:request.kind==='drivekey-hinkal-payment'?'drivekey-hinkal-payment-response':request.kind==='drivekey-hinkal-withdrawal'?'drivekey-hinkal-withdrawal-response':'drivekey-hinkal-swap-response',
   version:2,requestId:request.requestId,deviceId:request.deviceId,owner:request.owner,fingerprint,keyProfile:request.keyProfile,jobId:prepared.summary.jobId,
   signedMessageHash:prepared.capsule.witness.signedMessageHash,signedAt:new Date().toISOString(),spendingPublicKey:session.spendingPublicKey,eddsaSignature,chainId:1};current();
  return structuredClone({kind:'drivekey-offline-hinkal-proof-input' as const,version:1 as const,account,request,response,capsule:prepared.capsule,rootIndex:opened.rootIndex});
 }finally{session?.dispose();solSecret?.fill(0);for(const item of privateObjects)clearPrivate(item);}
}

const ownedSelfSchema=z.object({kind:z.literal('drivekey-offline-owned-self-hinkal-preparation'),version:z.literal(1),
 request:z.unknown(),account:z.unknown(),vault:z.unknown(),password:z.string().max(256),fingerprint:z.string().regex(/^0x[0-9a-f]{64}$/)}).strict();
/** Disjoint fixed key purpose. Online construction/ciphertexts and canonical
 * provider envelopes are not accepted by this command. */
async function prepareOfflineOwnedSelfHinkal(input:unknown){
 if(process.platform!=='linux'||process.argv[1]!=='/worker.cjs'||process.getuid?.()!==65534||!process.execArgv.includes('--jitless')||!process.execArgv.includes('--no-addons')||Object.values(networkInterfaces()).flat().some(n=>n&&!n.internal))
  throw Error('Owned Self preparation requires the confined offline Linux key worker.');
 const command=ownedSelfSchema.parse(structuredClone(input)),privateObjects:unknown[]=[command];
 let session:Awaited<ReturnType<typeof createHinkalSpendingSession>>|undefined,solSecret:Uint8Array|undefined;
 try{
  const kind=(command.request as {kind?:unknown})?.kind;
  const withdrawal=kind==='drivekey-owned-self-hinkal-withdrawal',swap=kind==='drivekey-owned-self-hinkal-swap';
  const review=swap?reviewOwnedSelfHinkalSwap:withdrawal?reviewOwnedSelfHinkalWithdrawal:reviewOwnedSelfHinkalPayment;
  const reviewed=await review(command.request);
  const request=reviewed.request,verified=await verifyHinkalAccount(command.account),account=verified.account,vault=multiVaultSchema.parse(command.vault);
  if(request.accountId!==verified.accountId||request.deviceId!==account.deviceId||request.owner!==account.owner||request.owner!==getAddress(vault.public.evmAddress)||request.deviceId!==vault.public.deviceId||command.fingerprint!==reviewed.fingerprint)
   throw Error('Exact disposable Self account, vault and request required.');
  const born=Date.now(),mono=performance.now(),current=()=>{const now=Date.now(),steady=performance.now();if(now<born||steady<mono||now-born>=90000||steady-mono>=90000||now<request.intent.createdAtMs||now>=request.intent.expiresAtMs)throw Error('Offline Self approval expired.');};current();
  const keys=await unlockMultiVault(vault,command.password),storage=Object.getOwnPropertyDescriptor(keys.sol,'_keypair')?.value,secret=storage&&Object.getOwnPropertyDescriptor(storage,'secretKey')?.value;
  if(!(secret instanceof Uint8Array)||secret.byteLength!==64)throw Error('Unsupported decrypted key storage.');solSecret=secret;
  if(getAddress(keys.evm.address)!==request.owner)throw Error('Unlocked Self source differs.');current();
  session=await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)),request.owner);
  if(qualificationDigest(session.spendingPublicKey)!==qualificationDigest(account.spendingPublicKey))throw Error('Enrolled Self spending key differs.');current();
  const createConstruction=swap?createOwnedSelfHinkalSwapConstruction:withdrawal?createOwnedSelfHinkalWithdrawalConstruction:createOwnedSelfHinkalConstruction;
  const prepare=swap?prepareOwnedSelfHinkalSwap:withdrawal?prepareOwnedSelfHinkalWithdrawal:prepareOwnedSelfHinkalPayment;
  const construction=await createConstruction(request,session.getNullifyingKey(),session.spendingPublicKey);
  const prepared=await prepare(request,construction,session.getNullifyingKey(),session.spendingPublicKey);
  privateObjects.push(prepared);current();
  const responseSchema=swap?ownedSelfHinkalSwapResponseSchema:withdrawal?ownedSelfHinkalWithdrawalResponseSchema:ownedSelfHinkalPaymentResponseSchema;
  const response=responseSchema.parse({kind:responseSchema.shape.kind.value,version:1,chainId:1,mainnetAuthority:false,requestId:request.requestId,deviceId:request.deviceId,accountId:request.accountId,owner:request.owner,fork:request.fork,fingerprint:reviewed.fingerprint,signedMessageHash:prepared.capsule.witness.signedMessageHash,signedAt:new Date().toISOString(),spendingPublicKey:session.spendingPublicKey,eddsaSignature:session.signVerifiedHash(BigInt(prepared.capsule.witness.signedMessageHash))});current();
  return structuredClone({kind:'drivekey-offline-owned-self-hinkal-proof-input' as const,version:1 as const,account,request,response,construction,capsule:prepared.capsule,rootIndex:request.selection.rootIndex});
 }finally{session?.dispose();solSecret?.fill(0);for(const value of privateObjects)clearPrivate(value);}
}
