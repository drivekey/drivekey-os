import {createHash} from 'node:crypto';
import {getAddress,ZeroAddress} from 'ethers';
import {z} from 'zod';
import {assertOfflineEnvironment} from './environment';
import {runSandbox,runPrivateHinkalPreparationSandbox,runPrivateHinkalProofSandbox} from './sandbox-process';
import {readBoundedExchangeBytes,writeBoundedExchangeBytesNoReplace,exchangeEntryExists} from './exchange-bytes';
import {parseHinkalAccountBytes,parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {hinkalAccountId} from '../core/hinkal-account';
import {ownedSelfHinkalPaymentRequestSchema,ownedSelfHinkalRecoverySchema,ownedSelfHinkalPaymentFingerprint,reviewOwnedSelfHinkalPayment,type OwnedSelfHinkalPaymentRequest} from '../core/hinkal-owned-self-payment';
import {ownedSelfHinkalWithdrawalFingerprint,ownedSelfHinkalWithdrawalRequestSchema,reviewOwnedSelfHinkalWithdrawal,type OwnedSelfHinkalWithdrawalRequest} from '../core/hinkal-owned-self-withdrawal';
import {ownedSelfHinkalSwapFingerprint,ownedSelfHinkalSwapRequestSchema,ownedSelfSwapReviewDisplay,reviewOwnedSelfHinkalSwap,type OwnedSelfHinkalSwapRequest} from '../core/hinkal-owned-self-swap';
import {OWNED_SELF_SWAP_FILES,OWNED_SELF_WITHDRAWAL_FILES} from '../core/hinkal-owned-self-files';
import {validateOwnedSelfHinkalProofBundle,validateOwnedSelfHinkalSwapProofBundle,validateOwnedSelfHinkalWithdrawalProofBundle} from '../core/hinkal-owned-self-proof-validation';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {qualificationDigest} from '../core/qualification-budget';
import {offlineOwnedSelfHinkalProofResultSchema,offlineOwnedSelfHinkalRetainedResultSchema} from './hinkal-proof-result';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';
import {PrivateHinkalProofFailure,type PrivateProofFailureReason} from './hinkal-proof-failure';
const fingerprint=z.string().regex(/^0x[0-9a-f]{64}$/),scope=z.enum(['owned-self-hinkal-payment','owned-self-hinkal-withdrawal','owned-self-hinkal-swap']);
const commandSchema=z.discriminatedUnion('action',[
 z.object({scope,action:z.literal('inspect')}).strict(),
 z.object({scope,action:z.literal('sign'),password:z.string().max(256),fingerprint,consent:z.literal(true)}).strict(),
 z.object({scope,action:z.literal('recover'),fingerprint,consent:z.literal(true)}).strict(),
]);
const node='/opt/drivekey/node/bin/node',parser='/opt/drivekey/drivekey-hinkal-owned-self-public-parser.cjs',accountParser='/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs',key='/opt/drivekey/drivekey-hinkal-proof-preparation-key-worker.cjs',proof='/opt/drivekey/drivekey-hinkal-proof-worker.cjs';
const paymentFiles={request:'unsigned-owned-self-hinkal-payment.json',recovery:'owned-self-hinkal-recovery.json',started:'owned-self-hinkal-offline-started.json',result:'owned-self-hinkal-offline-result.json',response:'signed-owned-self-hinkal-payment.json',proof:'owned-self-hinkal-local-proof.json'};
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex'),frame=(v:unknown)=>Buffer.from(JSON.stringify(v)),json=(b:Buffer)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(b),32768);
// Only these parent-known stages may reach the desktop. Never retain a child
// error/cause, stderr, witness, password or key material in this error object.
export class OwnedSelfOfflineStageError extends Error {
 constructor(readonly stage:'key-preparation'|'proof-computation',readonly reason?:PrivateProofFailureReason){
  super('Offline Self operation stopped.');this.name='OwnedSelfOfflineStageError';
 }
}
/** Approved never-funded fork purpose only. Private witness IPC is wiped;
 * exclusive markers and retained result recovery never regenerate a signature. */
export async function offlineOwnedSelfHinkalAction(input:unknown,directory:string,backupGuard?:UsbVerifiedBackupGuard){
 const command=commandSchema.parse(input);await assertOfflineEnvironment();
 const withdrawal=command.scope==='owned-self-hinkal-withdrawal',swap=command.scope==='owned-self-hinkal-swap';
 const files=swap?OWNED_SELF_SWAP_FILES:withdrawal?OWNED_SELF_WITHDRAWAL_FILES:paymentFiles;
 const requestSchema=swap?ownedSelfHinkalSwapRequestSchema:withdrawal?ownedSelfHinkalWithdrawalRequestSchema:ownedSelfHinkalPaymentRequestSchema;
 const reviewRequest=swap?reviewOwnedSelfHinkalSwap:withdrawal?reviewOwnedSelfHinkalWithdrawal:reviewOwnedSelfHinkalPayment;
 const validateBundle=swap?validateOwnedSelfHinkalSwapProofBundle:withdrawal?validateOwnedSelfHinkalWithdrawalProofBundle:validateOwnedSelfHinkalProofBundle;
 const read=()=>Promise.all([files.request,'hinkal-account.json','vault-multi-encrypted.json',files.recovery].map(name=>readBoundedExchangeBytes(directory,name))),bytes=await read();
 try{
  if(bytes[0].length>16384||bytes[3].length>2048)throw Error('Bounded Self request/recovery required.');
  const publicFrame=frame({kind:'drivekey-owned-self-public-parse',version:1,requestBase64:bytes[0].toString('base64'),recoveryBase64:bytes[3].toString('base64')});let parsedBytes:Buffer|undefined;
  let request:OwnedSelfHinkalPaymentRequest|OwnedSelfHinkalWithdrawalRequest|OwnedSelfHinkalSwapRequest,recovery:z.infer<typeof ownedSelfHinkalRecoverySchema>;
  try{parsedBytes=await runSandbox({node,program:parser,args:[],inputLimit:32768,outputLimit:32768,timeoutMs:20000,heapMb:128},publicFrame);const parsed=z.object({request:requestSchema,recovery:ownedSelfHinkalRecoverySchema}).strict().parse(json(parsedBytes));request=parsed.request;recovery=parsed.recovery;}
  finally{publicFrame.fill(0);parsedBytes?.fill(0);}
  const {account}=await parseHinkalAccountBytes(node,accountParser,bytes[1]),vault=await parseHinkalEncryptedVaultBytes(node,accountParser,bytes[2]);
  const fp=swap?ownedSelfHinkalSwapFingerprint(request):withdrawal?ownedSelfHinkalWithdrawalFingerprint(request):ownedSelfHinkalPaymentFingerprint(request);
  if(request.accountId!==hinkalAccountId(account)||request.owner!==account.owner||request.deviceId!==account.deviceId||request.owner!==getAddress(vault.public.evmAddress)||request.deviceId!==vault.public.deviceId||recovery.requestSHA256!==sha(bytes[0])||recovery.accountSHA256!==sha(bytes[1])||recovery.fingerprint!==fp)throw Error('Exact Self account, vault, request and recovery required.');
  const pins={accountSHA256:sha(bytes[1]),requestSHA256:sha(bytes[0]),recoverySHA256:sha(bytes[3]),vaultSHA256:sha(bytes[2])},unchanged=async()=>{const again=await read();try{if(again.some((v,i)=>!v.equals(bytes[i])))throw Error('Self signing inputs changed.');}finally{for(const b of again)b.fill(0);}};
  const exists=await Promise.all([files.result,files.started,files.response,files.proof].map(name=>exchangeEntryExists(directory,name)));
  const exportResult=async(result:z.infer<typeof offlineOwnedSelfHinkalProofResultSchema>)=>{
   if(result.accountId!==request.accountId||result.fingerprint!==fp)throw Error('Self proof result belongs to another approval.');
   await validateBundle(result.bundle,request,result.response,account.spendingPublicKey);
   for(const [name,value] of [[files.response,result.response],[files.proof,result.bundle]] as const){await assertOfflineEnvironment();await unchanged();const output=frame(value);try{if(await exchangeEntryExists(directory,name)){const current=await readBoundedExchangeBytes(directory,name);try{if(!current.equals(output))throw Error('Existing Self export differs; preserve it.');}finally{current.fill(0);}}else await writeBoundedExchangeBytesNoReplace(directory,name,output);}finally{output.fill(0);}}
   return{fingerprint:fp,responseFile:files.response,proofFile:files.proof,mainnetAuthority:false,message:'Unfunded Self authorization and verified proofs saved. No transaction was sent; the exact gas-paying transaction still needs offline signing.'};
  };
  if(exists[0]){
   if(command.action==='inspect')return{inspection:{state:'recoverable',canSign:false,canRecover:true,review:{action:command.scope,owner:request.owner,fingerprint:fp},message:'Verify retained Self proofs and finish exact exports without signing or proving again.'}};
   if(command.fingerprint!==fp)throw Error('Self recovery fingerprint differs.');
   const saved=await readBoundedExchangeBytes(directory,files.result);let verification:Buffer|undefined,output:Buffer|undefined;
   try{const retained=offlineOwnedSelfHinkalRetainedResultSchema.parse(json(saved));if(Object.entries(pins).some(([k,v])=>retained[k as keyof typeof pins]!==v))throw Error('Retained Self source bytes changed.');verification=frame({kind:'drivekey-offline-owned-self-hinkal-proof-verification',version:1,account,request,result:retained.result});output=await runPrivateHinkalProofSandbox({node,program:proof},verification);const checked=offlineOwnedSelfHinkalProofResultSchema.parse(json(output));if(qualificationDigest(checked)!==qualificationDigest(retained.result))throw Error('Retained Self verification changed the result.');await assertOfflineEnvironment();await unchanged();const again=await readBoundedExchangeBytes(directory,files.result);try{if(!again.equals(saved))throw Error('Retained Self result changed.');}finally{again.fill(0);}return await exportResult(checked);}
   finally{saved.fill(0);verification?.fill(0);output?.fill(0);}
  }
  if(command.action==='recover')throw Error('No complete retained Self result exists.');
  if(exists.slice(1).some(Boolean)){
   if(command.action==='inspect')return{inspection:{state:'blocked',canSign:false,review:{action:command.scope,owner:request.owner,fingerprint:fp},message:'An earlier Self attempt has no complete retained result. Preserve files; no automatic retry.'}};
   throw Error('Earlier Self attempt requires reconciliation; no automatic retry.');
  }
  const reviewed=await reviewRequest(request);await unchanged();
  if(command.action==='inspect'){
   const detail='tokens' in reviewed?ownedSelfSwapReviewDisplay(reviewed):{
    ...('recipient' in reviewed?{publicRecipient:reviewed.recipient}:{recipientInfo:reviewed.request.intent.recipientInfo}),
    recipientAmountBaseUnits:reviewed.recipientAmount,asset:reviewed.request.intent.token,
   };
   return{inspection:{state:'ready',canSign:true,review:{action:command.scope,fingerprint:fp,owner:request.owner,...detail,
    selectedGrossInputUnits:reviewed.selectedGross,maximumGrossSelectedInputUnits:request.intent.maximumGrossSelectedInputUnits,ownChangeUnits:reviewed.ownChange,
    originalSender:request.owner,relay:ZeroAddress,expiresAt:new Date(request.intent.expiresAtMs).toISOString(),mainnetAuthority:false},
    message:'Unfunded local-fork Self test. The source address pays local gas; signing and proofs remain offline.'}};
  }
  if(command.fingerprint!==fp||!backupGuard)throw Error('Exact Self fingerprint and verified backup guard required.');
  await backupGuard(bytes[2]);await assertOfflineEnvironment();await unchanged();let preparation:Buffer|undefined,witness:Buffer|undefined,resultBytes:Buffer|undefined;
  try{
   preparation=frame({kind:'drivekey-offline-owned-self-hinkal-preparation',version:1,request,account,vault,password:command.password,fingerprint:fp});if(preparation.length>131072)throw Error('Bounded Self preparation required.');
   const started=frame({kind:'drivekey-owned-self-hinkal-offline-started',version:1,fingerprint:fp,...pins});try{await writeBoundedExchangeBytesNoReplace(directory,files.started,started);}finally{started.fill(0);}
   await assertOfflineEnvironment();await unchanged();
   try{witness=await runPrivateHinkalPreparationSandbox({node,program:key},preparation);}catch{throw new OwnedSelfOfflineStageError('key-preparation');}
   preparation.fill(0);command.password='';
   await assertOfflineEnvironment();await unchanged();
   try{resultBytes=await runPrivateHinkalProofSandbox({node,program:proof},witness);}catch(error){throw new OwnedSelfOfflineStageError('proof-computation',error instanceof PrivateHinkalProofFailure?error.reason:undefined);}
   witness.fill(0);const result=offlineOwnedSelfHinkalProofResultSchema.parse(json(resultBytes));
   if(result.accountId!==request.accountId||result.fingerprint!==fp)throw Error('Self proof result differs from the approved account/request.');await validateBundle(result.bundle,request,result.response,account.spendingPublicKey);
   await backupGuard(bytes[2]);await assertOfflineEnvironment();await unchanged();await reviewRequest(request);
   const retained=frame({kind:'drivekey-offline-owned-self-hinkal-retained-result',version:1,...pins,result});try{await writeBoundedExchangeBytesNoReplace(directory,files.result,retained);}finally{retained.fill(0);}
   return await exportResult(result);
  }finally{preparation?.fill(0);witness?.fill(0);resultBytes?.fill(0);command.password='';}
 }finally{for(const b of bytes)b.fill(0);if(command.action==='sign')command.password='';}
}
