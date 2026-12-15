// View/witness-only computation. This module never accepts a spending vault,
// passphrase, spending private key, provider URL or transaction sender.
import {assertOfflineProofRandomness} from './hinkal-proof-bootstrap';
import {HinkalSelfProofPhaseError,type HinkalSelfProofPhase} from './hinkal-proof-failure';
import {PRIVATE_PROOF_COMPUTATION_BUDGET} from './hinkal-proof-limits';
import {createHash} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import snarkjs from '../public/hinkal-prover/snarkjs.min.js';
import {verifyHinkalAccount} from '../core/hinkal-account';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {qualificationDigest} from '../core/qualification-budget';
import {parseHinkalLocalProofRequest,hinkalLocalProofFingerprint} from '../core/hinkal-local-proof-request';
import {HINKAL_RELEASE_POLICY} from '../core/hinkal-release-policy';
import {hinkalJoblessWitnessSchema,hinkalProofCircuit,expectedHinkalJoblessPublicSignals,checkHinkalJoblessWitness,hinkalJoblessReviewFingerprint,attachHinkalJoblessSignature,type HinkalJoblessCapsule} from '../core/hinkal-jobless-proof';
import {prepareHinkalJoblessPayment,attachHinkalExistingOfflinePayment} from '../core/hinkal-jobless-payment-adapter';
import {prepareHinkalJoblessWithdrawal,attachHinkalExistingOfflineWithdrawal} from '../core/hinkal-jobless-withdrawal-adapter';
import {prepareHinkalJoblessSwap,attachHinkalExistingOfflineSwap} from '../core/hinkal-jobless-swap-adapter';
import {buildHinkalLocalProofBundle,buildOwnedSelfHinkalLocalProofBundle,buildOwnedSelfHinkalSwapProofBundle,buildOwnedSelfHinkalWithdrawalProofBundle,hinkalCommitmentProofInput,solidityProofSchema,hinkalSolidityProofForVerification} from '../core/hinkal-local-proof-bundle';
import {originalPrivateProofFixedArtifacts} from '../core/qualification-hinkal-private-proof-artifacts';
import {verifyHistoricalHinkalReturnedSignature} from '../core/hinkal-returned-signature';
import {validateHinkalLocalProofBundle} from '../core/hinkal-local-proof-validation';
import {parseHinkalOperationResponse} from '../core/hinkal-operation';
import {offlineHinkalProofResultSchema,offlineOwnedSelfHinkalProofResultSchema} from './hinkal-proof-result';
import {prepareOwnedSelfHinkalPayment,reviewOwnedSelfHinkalPayment,verifyOwnedSelfHinkalPaymentResponse} from '../core/hinkal-owned-self-payment';
import {prepareOwnedSelfHinkalWithdrawal,reviewOwnedSelfHinkalWithdrawal,verifyOwnedSelfHinkalWithdrawalResponse} from '../core/hinkal-owned-self-withdrawal';
import {prepareOwnedSelfHinkalSwap,reviewOwnedSelfHinkalSwap,verifyOwnedSelfHinkalSwapResponse} from '../core/hinkal-owned-self-swap';
import {validateOwnedSelfHinkalProofBundle,validateOwnedSelfHinkalSwapProofBundle,validateOwnedSelfHinkalWithdrawalProofBundle} from '../core/hinkal-owned-self-proof-validation';

const inputSchema=z.object({kind:z.literal('drivekey-offline-hinkal-proof-input'),version:z.literal(1),account:z.unknown(),request:z.unknown(),response:z.unknown(),capsule:z.unknown(),rootIndex:z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(v=>BigInt(v)<2n**256n)}).strict();
const same=(a:unknown,b:unknown)=>qualificationDigest(a)===qualificationDigest(b),sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
export const OFFLINE_HINKAL_PROOF_INPUT_LIMIT=262144,OFFLINE_HINKAL_PROOF_OUTPUT_LIMIT=30000;
export const OFFLINE_HINKAL_PROOF_ASSET_DIRECTORY='/opt/drivekey/hinkal-prover';
function wipe(value:unknown,seen=new Set<object>()){
 if(!value||typeof value!=='object'||seen.has(value))return;seen.add(value);
 if(value instanceof Uint8Array){value.fill(0);return;}
 for(const key of Object.keys(value)){const row=value as Record<string,unknown>;wipe(row[key],seen);try{if(typeof row[key]==='string')row[key]='';else if(typeof row[key]==='bigint')row[key]=0n;}catch{}}
}
async function artifact(pin:{file:string;bytes:number;sha256:string}){
 // Inside the dedicated sandbox only this fixed read-only mount exists.
 const file=join('/proof-assets',pin.file),before=await lstat(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size!==pin.bytes||await realpath(file)!==file)throw Error('Fixed offline proof artifact required.');
 const bytes=await readFile(file),after=await lstat(file);
 if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||bytes.length!==pin.bytes||sha(bytes)!==pin.sha256){bytes.fill(0);throw Error('Offline proof artifact changed.');}
 return bytes;
}
/** Canonical relay checks remain fixed. The disjoint unfunded Self purpose
 * below neither replaces them nor issues a canonical/Original capability.
 * Input capsule must have been opened/rebuilt inside the strict key process;
 * this worker independently repeats the fixed-policy and ownership checks.
 * Output is owner-private submission media (including note amounts/timestamps),
 * never loggable public metadata or a membership, financial or send capability. */
export async function proveOfflineHinkal(input:unknown){
 assertOfflineProofRandomness();
 if(process.platform!=='linux')throw Error('Offline private proof requires Linux isolation.');
 if((input as {kind?:unknown})?.kind==='drivekey-offline-owned-self-hinkal-proof-verification')return verifyRetainedOfflineOwnedSelfHinkal(input);
 if((input as {kind?:unknown})?.kind==='drivekey-offline-owned-self-hinkal-proof-input')return proveOfflineOwnedSelfHinkal(input);
 if((input as {kind?:unknown})?.kind==='drivekey-offline-hinkal-proof-verification')return verifyRetainedOfflineHinkalProof(input);
 const data=inputSchema.parse(structuredClone(input)),start=Date.now(),mono=performance.now(),privateObjects:unknown[]=[data],privateBytes:Uint8Array[]=[];
 let curve:Awaited<ReturnType<typeof snarkjs.curves.getCurveFromName>>|undefined;
 const globals=globalThis as typeof globalThis&{curve_bn128?:typeof curve|null};
 try{
  if(!HINKAL_RELEASE_POLICY)throw Error('Fixed private signing policy unavailable.');
  const q=parseHinkalLocalProofRequest(data.request),accountResult=await verifyHinkalAccount(data.account),account=accountResult.account,source=data.capsule as HinkalJoblessCapsule;
  if(q.version!==2||q.owner!==account.owner||q.deviceId!==account.deviceId||!source||typeof source!=='object')throw Error('Exact current account/request/capsule required.');
  const witness=hinkalJoblessWitnessSchema.parse(source.witness);privateObjects.push(witness);
  const current=()=>{const now=Date.now(),steady=performance.now();if(now<start||steady<mono||now-start>=PRIVATE_PROOF_COMPUTATION_BUDGET.timeoutMs||steady-mono>=PRIVATE_PROOF_COMPUTATION_BUDGET.timeoutMs||now<q.intent.createdAtMs||now>=q.intent.expiresAtMs)throw Error('Offline proof lifetime expired.');};current();
  const merkle={rootHashHinkal:witness.rootHashHinkal,rootHashHinkalIndex:data.rootIndex,inCommitmentSiblings:witness.inCommitmentSiblings,inCommitmentSiblingSides:witness.inCommitmentSiblingSides},args={request:q,nullifyingKey:BigInt(witness.nullifyingPrivateKey),spendingPublicKey:account.spendingPublicKey,merkle,nowMs:Date.now()};
  const prepared=q.kind==='drivekey-hinkal-swap'?await prepareHinkalJoblessSwap({...args,policy:HINKAL_RELEASE_POLICY.swap}):q.kind==='drivekey-hinkal-withdrawal'?await prepareHinkalJoblessWithdrawal({...args,policy:HINKAL_RELEASE_POLICY.payment}):await prepareHinkalJoblessPayment({...args,policy:HINKAL_RELEASE_POLICY.payment});privateObjects.push(prepared);current();
  if(!same(source,prepared.capsule))throw Error('Offline recovery capsule differs from the exact signed request and owned notes.');
  const provingInput=q.kind==='drivekey-hinkal-swap'?await attachHinkalExistingOfflineSwap(prepared as Awaited<ReturnType<typeof prepareHinkalJoblessSwap>>,data.response,HINKAL_RELEASE_POLICY.swap):q.kind==='drivekey-hinkal-withdrawal'?await attachHinkalExistingOfflineWithdrawal(prepared as Awaited<ReturnType<typeof prepareHinkalJoblessWithdrawal>>,data.response,HINKAL_RELEASE_POLICY.payment):await attachHinkalExistingOfflinePayment(prepared as Awaited<ReturnType<typeof prepareHinkalJoblessPayment>>,data.response,HINKAL_RELEASE_POLICY.payment);privateObjects.push(provingInput);current();
  const capsule=prepared.capsule,profile=hinkalProofCircuit(capsule.witness),fixed=originalPrivateProofFixedArtifacts(profile),files={}as Record<keyof typeof fixed,Buffer>;
  for(const role of Object.keys(fixed)as(keyof typeof fixed)[]){const bytes=await artifact(fixed[role]);privateBytes.push(bytes);files[role]=bytes;current();}
  const decode=(b:Uint8Array)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(b),8192)as{protocol?:unknown;curve?:unknown;nPublic?:unknown},mainVK=decode(files.mainVerificationKey),commitVK=decode(files.commitmentVerificationKey),mainCount=profile==='swap-2x2x1'?20:profile==='payment-1x2x2'?16:15,commitCount=profile==='swap-2x2x1'?10:5;
  if(mainVK.protocol!=='groth16'||mainVK.curve!=='bn128'||mainVK.nPublic!==mainCount||commitVK.protocol!=='groth16'||commitVK.curve!=='bn128'||commitVK.nPublic!==commitCount)throw Error('Fixed offline proof profiles differ.');
  const commitment=await hinkalCommitmentProofInput(capsule),mainSignals=await expectedHinkalJoblessPublicSignals(capsule);privateObjects.push(commitment);current();
  if(globals.curve_bn128)throw Error('Offline proof worker must start with a fresh curve.');
  assertOfflineProofRandomness();curve=await snarkjs.curves.getCurveFromName('bn128',{singleThread:true});globals.curve_bn128=curve;
  if(curve.tm.singleThread!==true||curve.tm.concurrency!==1||(curve.tm.workers?.length??0)!==0)throw Error('Fixed single-thread offline prover required.');current();
  assertOfflineProofRandomness();const main=await snarkjs.groth16.fullProve(provingInput,files.mainWasm,files.mainZkey,undefined,undefined,{singleThread:true});current();
  assertOfflineProofRandomness();const comm=await snarkjs.groth16.fullProve(commitment.input,files.commitmentWasm,files.commitmentZkey,undefined,undefined,{singleThread:true});current();
  if(!same(main.publicSignals,mainSignals)||!same(comm.publicSignals,commitment.expectedPublicSignals)||await snarkjs.groth16.verify(mainVK,main.publicSignals,main.proof)!==true||await snarkjs.groth16.verify(commitVK,comm.publicSignals,comm.proof)!==true)throw Error('Offline proof pairing/public signals failed.');current();
  const solidity=async(result:typeof main)=>{const encoded=await snarkjs.groth16.exportSolidityCallData(result.proof,result.publicSignals);if(Buffer.byteLength(encoded)>16384)throw Error('Bounded Solidity proof required.');const value=parseStrictPublicJson('['+encoded+']',16386);if(!Array.isArray(value)||value.length!==4||!same(value[3],result.publicSignals.map((v:string)=>'0x'+BigInt(v).toString(16).padStart(64,'0'))))throw Error('Exact Solidity proof signals required.');return solidityProofSchema.parse({a:value[0],b:value[1],c:value[2]});};
  const bundle=await buildHinkalLocalProofBundle({capsule,rootIndex:data.rootIndex,fingerprint:hinkalLocalProofFingerprint(q),main:await solidity(main),mainPublicSignals:main.publicSignals,commitment:await solidity(comm),commitmentPublicSignals:comm.publicSignals});current();
  const result={kind:'drivekey-offline-hinkal-proof-result' as const,version:1 as const,accountId:accountResult.accountId,fingerprint:hinkalLocalProofFingerprint(q),response:data.response,bundle};
  validateHinkalLocalProofBundle(bundle,{kind:q.kind==='drivekey-hinkal-payment'?'payment':q.kind==='drivekey-hinkal-withdrawal'?'withdrawal':'swap',requestText:JSON.stringify(q),responseText:JSON.stringify(data.response)});current();
  if(Buffer.byteLength(JSON.stringify(result))>OFFLINE_HINKAL_PROOF_OUTPUT_LIMIT)throw Error('Bounded private offline proof result required.');return structuredClone(result);
 }finally{try{if(curve)await curve.terminate();}finally{if(curve)globals.curve_bn128=null;for(const b of privateBytes)b.fill(0);for(const o of privateObjects)wipe(o);}}
}

const ownedSelfInputSchema=z.object({kind:z.literal('drivekey-offline-owned-self-hinkal-proof-input'),version:z.literal(1),account:z.unknown(),request:z.unknown(),response:z.unknown(),construction:z.unknown(),capsule:z.unknown(),rootIndex:z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(v=>BigInt(v)<2n**256n)}).strict();
function ownedSelfProofOperations(request:unknown){
 const kind=(request as {kind?:unknown})?.kind;
 if(kind==='drivekey-owned-self-hinkal-swap')return {profile:'swap-2x2x1' as const,mainSignals:20,commitmentSignals:10,
  review:reviewOwnedSelfHinkalSwap,prepare:prepareOwnedSelfHinkalSwap,verifyResponse:verifyOwnedSelfHinkalSwapResponse,
  buildBundle:buildOwnedSelfHinkalSwapProofBundle,validateBundle:validateOwnedSelfHinkalSwapProofBundle};
 if(kind==='drivekey-owned-self-hinkal-withdrawal')return {profile:'withdrawal-1x2x1' as const,mainSignals:15,commitmentSignals:5,
  review:reviewOwnedSelfHinkalWithdrawal,prepare:prepareOwnedSelfHinkalWithdrawal,verifyResponse:verifyOwnedSelfHinkalWithdrawalResponse,
  buildBundle:buildOwnedSelfHinkalWithdrawalProofBundle,validateBundle:validateOwnedSelfHinkalWithdrawalProofBundle};
 return {profile:'payment-1x2x2' as const,mainSignals:16,commitmentSignals:5,
  review:reviewOwnedSelfHinkalPayment,prepare:prepareOwnedSelfHinkalPayment,verifyResponse:verifyOwnedSelfHinkalPaymentResponse,
  buildBundle:buildOwnedSelfHinkalLocalProofBundle,validateBundle:validateOwnedSelfHinkalProofBundle};
}
/** Same fixed local Groth16 assets/entropy/isolation, separate request/signature
 * origin. This path cannot parse a canonical response or issue a send permit. */
async function proveOfflineOwnedSelfHinkal(input:unknown){
 const data=ownedSelfInputSchema.parse(structuredClone(input)),privateObjects:unknown[]=[data],privateBytes:Uint8Array[]=[],start=Date.now(),mono=performance.now();
 let phase:HinkalSelfProofPhase='request-validation';
 let curve:Awaited<ReturnType<typeof snarkjs.curves.getCurveFromName>>|undefined;const globals=globalThis as typeof globalThis&{curve_bn128?:typeof curve|null};
 try{
  const operations=ownedSelfProofOperations(data.request);
  const {prepare,verifyResponse,buildBundle,validateBundle,profile,mainSignals,commitmentSignals}=operations;
  const reviewed=await operations.review(data.request);
  const q=reviewed.request,verified=await verifyHinkalAccount(data.account),source=data.capsule as HinkalJoblessCapsule;
  if(q.accountId!==verified.accountId||q.deviceId!==verified.account.deviceId||q.owner!==verified.account.owner||!source||typeof source!=='object')throw Error('Exact disposable Self account/request required.');
  const current=()=>{const now=Date.now(),steady=performance.now();if(now<start||steady<mono||now-start>=PRIVATE_PROOF_COMPUTATION_BUDGET.timeoutMs||steady-mono>=PRIVATE_PROOF_COMPUTATION_BUDGET.timeoutMs||now<q.intent.createdAtMs||now>=q.intent.expiresAtMs)throw Error('Offline Self proof lifetime expired.');};current();
  phase='witness-validation';const witness=hinkalJoblessWitnessSchema.parse(source.witness);privateObjects.push(witness);
  if(!same(witness.spendingPublicKey,verified.account.spendingPublicKey))throw Error('Self proof witness belongs to another enrolled key.');
  const prepared=await prepare(q,data.construction,BigInt(witness.nullifyingPrivateKey),verified.account.spendingPublicKey);privateObjects.push(prepared);current();
  if(data.rootIndex!==prepared.rootIndex||!same(source,prepared.capsule))throw Error('Self proof capsule differs from its request.');
  const response=await verifyResponse(q,data.response,verified.account.spendingPublicKey,prepared.capsule.witness.signedMessageHash),review=await checkHinkalJoblessWitness(prepared.capsule);
  const provingInput=await attachHinkalJoblessSignature(prepared.capsule,{kind:'hinkal-jobless-signature',version:1,requestFingerprint:hinkalJoblessReviewFingerprint(review),signedMessageHash:response.signedMessageHash,spendingPublicKey:response.spendingPublicKey,eddsaSignature:response.eddsaSignature});privateObjects.push(provingInput);current();
  const capsule=prepared.capsule;if(hinkalProofCircuit(capsule.witness)!==profile)throw Error('Exact Self operation circuit required.');
  phase='artifacts';const fixed=originalPrivateProofFixedArtifacts(profile),files={}as Record<keyof typeof fixed,Buffer>;
  for(const role of Object.keys(fixed)as(keyof typeof fixed)[]){const bytes=await artifact(fixed[role]);privateBytes.push(bytes);files[role]=bytes;current();}
  const decode=(b:Uint8Array)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(b),8192)as{protocol?:unknown;curve?:unknown;nPublic?:unknown},mainVK=decode(files.mainVerificationKey),commitVK=decode(files.commitmentVerificationKey);
  if(mainVK.protocol!=='groth16'||mainVK.curve!=='bn128'||mainVK.nPublic!==mainSignals||commitVK.protocol!=='groth16'||commitVK.curve!=='bn128'||commitVK.nPublic!==commitmentSignals)throw Error('Fixed Self proof profiles differ.');
  const commitment=await hinkalCommitmentProofInput(capsule),expected=await expectedHinkalJoblessPublicSignals(capsule);privateObjects.push(commitment);current();
  phase='curve';if(globals.curve_bn128)throw Error('Self proof requires a fresh curve.');assertOfflineProofRandomness();curve=await snarkjs.curves.getCurveFromName('bn128',{singleThread:true});globals.curve_bn128=curve;
  if(curve.tm.singleThread!==true||curve.tm.concurrency!==1||(curve.tm.workers?.length??0)!==0)throw Error('Fixed single-thread Self prover required.');current();
  phase='main-proof';assertOfflineProofRandomness();const main=await snarkjs.groth16.fullProve(provingInput,files.mainWasm,files.mainZkey,undefined,undefined,{singleThread:true});current();
  phase='commitment-proof';assertOfflineProofRandomness();const comm=await snarkjs.groth16.fullProve(commitment.input,files.commitmentWasm,files.commitmentZkey,undefined,undefined,{singleThread:true});current();
  phase='pairing';if(!same(main.publicSignals,expected)||!same(comm.publicSignals,commitment.expectedPublicSignals)||await snarkjs.groth16.verify(mainVK,main.publicSignals,main.proof)!==true||await snarkjs.groth16.verify(commitVK,comm.publicSignals,comm.proof)!==true)throw Error('Self proof pairing/public signals failed.');current();
  const solidity=async(result:typeof main)=>{const encoded=await snarkjs.groth16.exportSolidityCallData(result.proof,result.publicSignals);if(Buffer.byteLength(encoded)>16384)throw Error('Bounded Solidity proof required.');const value=parseStrictPublicJson('['+encoded+']',16386);if(!Array.isArray(value)||value.length!==4||!same(value[3],result.publicSignals.map((v:string)=>'0x'+BigInt(v).toString(16).padStart(64,'0'))))throw Error('Exact Solidity proof signals required.');return solidityProofSchema.parse({a:value[0],b:value[1],c:value[2]});};
  phase='bundle';const bundle=await buildBundle({request:q,construction:data.construction,capsule,rootIndex:data.rootIndex,fingerprint:reviewed.fingerprint,main:await solidity(main),mainPublicSignals:main.publicSignals,commitment:await solidity(comm),commitmentPublicSignals:comm.publicSignals});current();
  const result=offlineOwnedSelfHinkalProofResultSchema.parse({kind:'drivekey-offline-owned-self-hinkal-proof-result',version:1,mainnetAuthority:false,accountId:verified.accountId,fingerprint:reviewed.fingerprint,response,bundle});
  await validateBundle(bundle,q,response,verified.account.spendingPublicKey);current();
  if(Buffer.byteLength(JSON.stringify(result))>OFFLINE_HINKAL_PROOF_OUTPUT_LIMIT)throw Error('Bounded owned Self proof result required.');return structuredClone(result);
 }catch{throw new HinkalSelfProofPhaseError(phase);}finally{try{if(curve)await curve.terminate();}finally{if(curve)globals.curve_bn128=null;for(const bytes of privateBytes)bytes.fill(0);for(const value of privateObjects)wipe(value);}}
}

async function verifyRetainedOfflineOwnedSelfHinkal(input:unknown){
 const data=z.object({kind:z.literal('drivekey-offline-owned-self-hinkal-proof-verification'),version:z.literal(1),account:z.unknown(),request:z.unknown(),result:offlineOwnedSelfHinkalProofResultSchema}).strict().parse(structuredClone(input)),privateBytes:Buffer[]=[];
 let curve:Awaited<ReturnType<typeof snarkjs.curves.getCurveFromName>>|undefined;const globals=globalThis as typeof globalThis&{curve_bn128?:typeof curve|null};
 try{
  const {profile,mainSignals,commitmentSignals,review,validateBundle}=ownedSelfProofOperations(data.request);
  const verified=await verifyHinkalAccount(data.account),checked=await validateBundle(data.result.bundle,data.request,data.result.response,verified.account.spendingPublicKey);
  const at=checked.bundle.generatedAtMs;
  const q=(await review(data.request,at)).request;
  if(q.accountId!==verified.accountId||q.deviceId!==verified.account.deviceId||q.owner!==verified.account.owner||data.result.accountId!==verified.accountId||data.result.fingerprint!==checked.bundle.fingerprint)throw Error('Retained Self proof belongs to another account/request.');
  const fixed=originalPrivateProofFixedArtifacts(profile),mainBytes=await artifact(fixed.mainVerificationKey);privateBytes.push(mainBytes);const commitmentBytes=await artifact(fixed.commitmentVerificationKey);privateBytes.push(commitmentBytes);
  const decode=(b:Buffer)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(b),8192) as {protocol?:unknown;curve?:unknown;nPublic?:unknown},mainVK=decode(mainBytes),commitVK=decode(commitmentBytes);
  if(mainVK.protocol!=='groth16'||mainVK.curve!=='bn128'||mainVK.nPublic!==mainSignals||commitVK.protocol!=='groth16'||commitVK.curve!=='bn128'||commitVK.nPublic!==commitmentSignals||globals.curve_bn128)throw Error('Exact retained Self verification profiles required.');
  assertOfflineProofRandomness();curve=await snarkjs.curves.getCurveFromName('bn128',{singleThread:true});globals.curve_bn128=curve;
  if(curve.tm.singleThread!==true||curve.tm.concurrency!==1||(curve.tm.workers?.length??0)!==0||await snarkjs.groth16.verify(mainVK,checked.bundle.mainPublicSignals,hinkalSolidityProofForVerification(checked.bundle.main))!==true||await snarkjs.groth16.verify(commitVK,checked.bundle.commitmentPublicSignals,hinkalSolidityProofForVerification(checked.bundle.commitment))!==true)throw Error('Retained Self proof pairing failed.');
  if(Buffer.byteLength(JSON.stringify(data.result))>OFFLINE_HINKAL_PROOF_OUTPUT_LIMIT)throw Error('Bounded retained Self proof required.');return structuredClone(data.result);
 }finally{try{if(curve)await curve.terminate();}finally{if(curve)globals.curve_bn128=null;for(const bytes of privateBytes)bytes.fill(0);wipe(data);}}
}

/** Data-only recovery: verify retained signatures, transport and both pairings.
 * Expiry does not destroy historical output; it never grants a fresh approval. */
async function verifyRetainedOfflineHinkalProof(input:unknown){
 const data=z.object({kind:z.literal('drivekey-offline-hinkal-proof-verification'),version:z.literal(1),account:z.unknown(),request:z.unknown(),result:offlineHinkalProofResultSchema}).strict().parse(structuredClone(input));
 const privateBytes:Buffer[]=[];let curve:Awaited<ReturnType<typeof snarkjs.curves.getCurveFromName>>|undefined;
 const globals=globalThis as typeof globalThis&{curve_bn128?:typeof curve|null};
 try{
  const policy=HINKAL_RELEASE_POLICY;if(!policy)throw Error('Fixed Hinkal proof policy required.');
  const request=parseHinkalLocalProofRequest(data.request),verified=await verifyHinkalAccount(data.account),result=data.result,kind=request.kind==='drivekey-hinkal-payment'?'payment':request.kind==='drivekey-hinkal-withdrawal'?'withdrawal':'swap',response=parseHinkalOperationResponse(kind,result.response),signedAt=Date.parse(response.signedAt);
  if(request.version!==2||request.owner!==verified.account.owner||request.deviceId!==verified.account.deviceId||result.accountId!==verified.accountId||result.fingerprint!==hinkalLocalProofFingerprint(request)||!Number.isSafeInteger(signedAt)||signedAt>Date.now())throw Error('Retained proof belongs to another account or request.');
  await verifyHistoricalHinkalReturnedSignature(response,request,result.fingerprint,verified.account.spendingPublicKey,kind==='swap'?policy.swap.enclaveSigner:policy.payment.enclaveSigner);
  validateHinkalLocalProofBundle(result.bundle,{kind,requestText:JSON.stringify(request),responseText:JSON.stringify(response)});
  const bundle=result.bundle as Awaited<ReturnType<typeof buildHinkalLocalProofBundle>>;
  if(bundle.generatedAtMs<signedAt)throw Error('Proof predates the offline signature.');
  const profile=kind==='payment'?'payment-1x2x2':kind==='withdrawal'?'withdrawal-1x2x1':'swap-2x2x1',fixed=originalPrivateProofFixedArtifacts(profile),mainBytes=await artifact(fixed.mainVerificationKey);privateBytes.push(mainBytes);
  const commitmentBytes=await artifact(fixed.commitmentVerificationKey);privateBytes.push(commitmentBytes);
  const vk=(b:Buffer)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(b),8192),mainVK=vk(mainBytes),commitVK=vk(commitmentBytes);
  if(globals.curve_bn128)throw Error('Fresh isolated proof verifier required.');assertOfflineProofRandomness();curve=await snarkjs.curves.getCurveFromName('bn128',{singleThread:true});globals.curve_bn128=curve;
  if(curve.tm.singleThread!==true||curve.tm.concurrency!==1||(curve.tm.workers?.length??0)!==0||await snarkjs.groth16.verify(mainVK,bundle.mainPublicSignals,hinkalSolidityProofForVerification(bundle.main))!==true||await snarkjs.groth16.verify(commitVK,bundle.commitmentPublicSignals,hinkalSolidityProofForVerification(bundle.commitment))!==true)throw Error('Retained proof pairing failed.');
  if(Buffer.byteLength(JSON.stringify(result))>OFFLINE_HINKAL_PROOF_OUTPUT_LIMIT)throw Error('Bounded retained proof required.');return structuredClone(result);
 }finally{try{if(curve)await curve.terminate();}finally{if(curve)globals.curve_bn128=null;for(const bytes of privateBytes)bytes.fill(0);wipe(data);}}
}
