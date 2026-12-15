import {createHash} from 'node:crypto';
import {getAddress} from 'ethers';
import {z} from 'zod';
import {HINKAL_RELEASE_POLICY} from '../core/hinkal-release-policy';
import {reviewHinkalPublicTerms} from '../core/hinkal-public-review';
import {reviewHinkalWithdrawalPublicTerms} from '../core/hinkal-withdrawal-public-review';
import {parseHinkalLocalProofRequest,hinkalLocalProofFingerprint} from '../core/hinkal-local-proof-request';
import {hinkalAccountId} from '../core/hinkal-account';
import {verifyHinkalReturnedSignature} from '../core/hinkal-returned-signature';
import {validateHinkalLocalProofBundle} from '../core/hinkal-local-proof-validation';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {qualificationDigest} from '../core/qualification-budget';
import {parseHinkalOperationResponse} from '../core/hinkal-operation';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists,exchangeSetAsideStamp,readBoundedExchangeBytes,readHinkalProofRecoveryBytes,setAsideExchangeEntry,writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {parseHinkalAccountBytes,parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {parseIsolatedHinkalPayment} from './hinkal-payment-isolation';
import {parseIsolatedHinkalSwap} from './hinkal-swap-isolation';
import {parseIsolatedHinkalWithdrawal} from './hinkal-withdrawal-isolation';
import {runPrivateHinkalPreparationSandbox,runPrivateHinkalProofSandbox} from './sandbox-process';
import {offlineHinkalProofResultSchema,offlineHinkalRetainedResultSchema} from './hinkal-proof-result';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';

const scope=z.enum(['hinkal-payment','hinkal-withdrawal','hinkal-swap']),fingerprint=z.string().regex(/^0x[0-9a-f]{64}$/);
const schema=z.discriminatedUnion('action',[
 z.object({scope,action:z.literal('inspect')}).strict(),
 z.object({scope,action:z.literal('sign'),password:z.string().max(256),fingerprint,consent:z.literal(true)}).strict(),
 z.object({scope,action:z.literal('recover'),fingerprint,consent:z.literal(true)}).strict(),
 z.object({scope,action:z.literal('set-aside'),consent:z.literal(true)}).strict(),
]);
const node='/opt/drivekey/node/bin/node',parser='/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs',proof='/opt/drivekey/drivekey-hinkal-proof-worker.cjs',key='/opt/drivekey/drivekey-hinkal-proof-preparation-key-worker.cjs';
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex'),json=(bytes:Buffer,limit=32768)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes),limit);
const frame=(value:unknown)=>Buffer.from(JSON.stringify(value));
const pin=z.string().regex(/^[0-9a-f]{64}$/),startedSchema=z.object({kind:z.literal('drivekey-offline-hinkal-started'),version:z.literal(1),fingerprint,accountSHA256:pin,requestSHA256:pin,recoverySHA256:pin}).strict();

/** Production workers/policy are fixed here, never supplied by imported media.
 * The key process exits before the internal witness enters the WASM process.
 * Only the exact retained proof/signature result is ever exported to media. */
export async function offlineHinkalProofAction(input:unknown,directory:string,backupGuard?:UsbVerifiedBackupGuard){
 const command=schema.parse(input);await assertOfflineEnvironment();const policy=HINKAL_RELEASE_POLICY;if(!policy)throw Error('Hinkal production signing policy is not accepted.');
 const kind=command.scope==='hinkal-payment'?'payment':command.scope==='hinkal-withdrawal'?'withdrawal':'swap',prefix='hinkal-'+kind,
  files={request:'unsigned-'+prefix+'.json',response:'signed-'+prefix+'.json',proof:prefix+'-local-proof.json',result:prefix+'-offline-result.json',started:prefix+'-offline-started.json'};
 const readInputs=()=>Promise.all([readBoundedExchangeBytes(directory,files.request),readBoundedExchangeBytes(directory,'hinkal-account.json'),readBoundedExchangeBytes(directory,'vault-multi-encrypted.json'),readHinkalProofRecoveryBytes(directory)]);
 const bytes=await readInputs();
 try{
  const parsed=kind==='payment'?await parseIsolatedHinkalPayment(node,'/opt/drivekey/drivekey-hinkal-payment-public-parser.cjs',bytes[0]):kind==='withdrawal'?await parseIsolatedHinkalWithdrawal(node,'/opt/drivekey/drivekey-hinkal-withdrawal-public-parser.cjs',bytes[0]):await parseIsolatedHinkalSwap(node,'/opt/drivekey/drivekey-hinkal-swap-public-parser.cjs',bytes[0]),
   request=parseHinkalLocalProofRequest(parsed),{account}=await parseHinkalAccountBytes(node,parser,bytes[1]),vault=await parseHinkalEncryptedVaultBytes(node,parser,bytes[2]),fp=hinkalLocalProofFingerprint(request);
  if(request.version!==2||request.owner!==account.owner||request.deviceId!==account.deviceId||request.owner!==getAddress(vault.public.evmAddress)||request.deviceId!==vault.public.deviceId)throw Error('Exact current Hinkal account and vault required.');
  const pins={accountSHA256:sha(bytes[1]),requestSHA256:sha(bytes[0]),recoverySHA256:sha(bytes[3])};
  const unchanged=async()=>{const next=await readInputs();try{if(next.some((value,i)=>!value.equals(bytes[i])))throw Error('Hinkal request or recovery changed.');}finally{for(const value of next)value.fill(0);}};
  const exists=await Promise.all([files.result,files.started,files.response,files.proof].map(name=>exchangeEntryExists(directory,name)));
  const exportResult=async(result:ReturnType<typeof offlineHinkalProofResultSchema.parse>)=>{
   if(result.accountId!==hinkalAccountId(account)||result.fingerprint!==fp)throw Error('Offline result belongs to another account/request.');
   const values:[string,unknown][]=[[files.response,result.response],[files.proof,result.bundle]];
   for(const [name,value]of values){await assertOfflineEnvironment();await unchanged();const output=frame(value);try{
    if(await exchangeEntryExists(directory,name)){const actual=await readBoundedExchangeBytes(directory,name);try{if(!actual.equals(output))throw Error('Existing Hinkal export differs; it will not be replaced.');}finally{actual.fill(0);}}
    else await writeBoundedExchangeBytesNoReplace(directory,name,output);
   }finally{output.fill(0);}}
   return{fingerprint:fp,resultFile:files.result,responseFile:files.response,proofFile:files.proof,
    message:'Exact offline signature and verified proofs saved. Import the combined result in the dapp, then review before explicit submission.'};
  };
  if(exists[0]){
   // Explicit set-aside only: the retained result must parse and be bound, by request bytes and fingerprint, to another request,
   // and every other existing file of the attempt must be that result's own marker or exact export. Otherwise nothing is offered.
   const other=async()=>{try{const held=await readBoundedExchangeBytes(directory,files.result);try{const retained=offlineHinkalRetainedResultSchema.parse(json(held));
    if(retained.requestSHA256===pins.requestSHA256||retained.result.fingerprint===fp)return null;
    const names:string[]=[],seen=[sha(held)];
    for(const name of [files.started,files.response,files.proof]){
     if(!await exchangeEntryExists(directory,name))continue;const bytes=await readBoundedExchangeBytes(directory,name);
     try{
      if(name===files.started){const marker=startedSchema.parse(json(bytes));
       if(marker.fingerprint!==retained.result.fingerprint||marker.requestSHA256!==retained.requestSHA256||marker.accountSHA256!==retained.accountSHA256||marker.recoverySHA256!==retained.recoverySHA256)return null;
      }else{const output=frame(name===files.response?retained.result.response:retained.result.bundle);try{if(!bytes.equals(output))return null;}finally{output.fill(0);}}
      names.push(name);seen.push(name,sha(bytes));
     }finally{bytes.fill(0);}
    }
    return{names:[...names,files.result],token:seen.join(':')};}finally{held.fill(0);}}catch{return null;}};
   if(command.action==='set-aside'){
    const held=await other();if(!held)throw Error('Set-aside requires a complete earlier Hinkal result for a different request. Nothing was moved.');
    await assertOfflineEnvironment();await unchanged();if((await other())?.token!==held.token)throw Error('Retained result changed. Nothing was moved.');
    // The result moves last, so an interrupted set-aside stays recoverable and can be repeated.
    const stamp=exchangeSetAsideStamp(),setAside:{from:string;to:string}[]=[];
    for(const name of held.names)setAside.push(await setAsideExchangeEntry(directory,name,stamp));
    return{setAside,message:'Earlier Hinkal attempt kept under done- names. Nothing was signed or deleted. Inspect the current request before approving.'};
   }
   if(command.action==='inspect')return{inspection:{state:'recoverable',canSign:false,canRecover:true,canSetAside:!!await other(),review:{action:command.scope,fingerprint:fp,owner:account.owner},message:'A retained result exists. Verify it and finish its exact exports without unlocking, signing or proving again.'}};
   if(command.fingerprint!==fp)throw Error('Hinkal recovery fingerprint changed.');
   const retainedBytes=await readBoundedExchangeBytes(directory,files.result);let verification:Buffer|undefined,output:Buffer|undefined;
   try{
    const retained=offlineHinkalRetainedResultSchema.parse(json(retainedBytes));
    if(Object.entries(pins).some(([name,value])=>retained[name as keyof typeof pins]!==value))throw Error('Retained result source bytes differ.');
    verification=frame({kind:'drivekey-offline-hinkal-proof-verification',version:1,account,request,result:retained.result});
    output=await runPrivateHinkalProofSandbox({node,program:proof},verification);const result=offlineHinkalProofResultSchema.parse(json(output));
    if(qualificationDigest(result)!==qualificationDigest(retained.result))throw Error('Retained verifier changed the exact result.');
    await assertOfflineEnvironment();await unchanged();const again=await readBoundedExchangeBytes(directory,files.result);try{if(!retainedBytes.equals(again))throw Error('Retained result changed during verification.');}finally{again.fill(0);}
    return await exportResult(result);
   }finally{retainedBytes.fill(0);verification?.fill(0);output?.fill(0);}
  }
  if(command.action==='recover')throw Error('No complete retained Hinkal result exists.');
  if(command.action==='set-aside')throw Error('Set-aside requires a complete earlier Hinkal result for a different request. Nothing was moved.');
  if(exists[1]||exists[2]||exists[3]){
   if(command.action==='inspect')return{inspection:{state:'blocked',canSign:false,canSetAside:false,review:{action:command.scope,fingerprint:fp,owner:account.owner},message:'An earlier signing attempt or export exists without a complete retained result. Preserve it; no automatic retry is permitted.'}};
   throw Error('Earlier Hinkal attempt requires reconciliation; no automatic retry.');
  }
  const review=kind==='withdrawal'?reviewHinkalWithdrawalPublicTerms(request,policy.payment):await reviewHinkalPublicTerms(kind,request,policy);await unchanged();
  if(command.action==='inspect')return{inspection:{state:'ready',canSign:true,canSetAside:false,review,message:'Review these exact terms. The offline key worker checks ownership; proofs are generated separately without spending keys.'}};
  if(command.fingerprint!==fp||review.fingerprint!==fp)throw Error('Hinkal approval fingerprint changed.');
  await backupGuard?.(bytes[2]);await assertOfflineEnvironment();await unchanged();
  let preparation:Buffer|undefined,witness:Buffer|undefined,resultBytes:Buffer|undefined;
  try{
   preparation=frame({kind:'drivekey-offline-hinkal-proof-preparation',version:1,request,account,recovery:json(bytes[3],65536),vault,password:command.password,fingerprint:fp});
   if(preparation.length>131072)throw Error('Offline Hinkal preparation exceeds its bound.');
   // A durable, exclusive attempt marker prevents a crash before result storage
   // from silently generating a second signature/proof on the next invocation.
   const started=frame({kind:'drivekey-offline-hinkal-started',version:1,fingerprint:fp,...pins});try{await writeBoundedExchangeBytesNoReplace(directory,files.started,started);}finally{started.fill(0);}
   await assertOfflineEnvironment();await unchanged();witness=await runPrivateHinkalPreparationSandbox({node,program:key},preparation);preparation.fill(0);command.password='';
   await assertOfflineEnvironment();await unchanged();resultBytes=await runPrivateHinkalProofSandbox({node,program:proof},witness);witness.fill(0);
   const result=offlineHinkalProofResultSchema.parse(json(resultBytes));
   if(result.accountId!==hinkalAccountId(account)||result.fingerprint!==fp)throw Error('Offline proof result differs from the approved account/request.');
   await verifyHinkalReturnedSignature(parseHinkalOperationResponse(kind,result.response),request,fp,account.spendingPublicKey,kind==='swap'?policy.swap.enclaveSigner:policy.payment.enclaveSigner);
   validateHinkalLocalProofBundle(result.bundle,{kind,requestText:JSON.stringify(request),responseText:JSON.stringify(result.response)});
   await backupGuard?.(bytes[2]);await assertOfflineEnvironment();await unchanged();
   if(Date.now()<request.intent.createdAtMs||Date.now()>=request.intent.expiresAtMs)throw Error('Hinkal approval expired before result retention.');
   const retained=frame({kind:'drivekey-offline-hinkal-retained-result',version:1,...pins,result});
   try{await writeBoundedExchangeBytesNoReplace(directory,files.result,retained);}finally{retained.fill(0);}
   return await exportResult(result);
  }finally{preparation?.fill(0);witness?.fill(0);resultBytes?.fill(0);command.password='';}
 }finally{for(const value of bytes)value.fill(0);}
}
