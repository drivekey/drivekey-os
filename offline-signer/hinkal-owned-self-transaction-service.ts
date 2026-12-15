// Disjoint unfunded Self purpose within the existing USB dispatcher. Exact
// retained proof verification precedes a separately confined EOA key process.
// No provider, RPC, Native admission, fiat valuation or submission lives here.
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {getAddress} from 'ethers';
import {assertOfflineEnvironment} from './environment';
import {runSandbox,runPrivateHinkalProofSandbox,runPrivateHinkalPreparationSandbox} from './sandbox-process';
import {readBoundedExchangeBytes,writeBoundedExchangeBytesNoReplace,exchangeEntryExists} from './exchange-bytes';
import {parseHinkalAccountBytes,parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {hinkalAccountId} from '../core/hinkal-account';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {qualificationDigest} from '../core/qualification-budget';
import {ownedSelfHinkalPaymentRequestSchema,ownedSelfHinkalRecoverySchema} from '../core/hinkal-owned-self-payment';
import {ownedSelfHinkalWithdrawalRequestSchema} from '../core/hinkal-owned-self-withdrawal';
import {ownedSelfHinkalSwapRequestSchema} from '../core/hinkal-owned-self-swap';
import {OWNED_SELF_SWAP_FILES,OWNED_SELF_WITHDRAWAL_FILES} from '../core/hinkal-owned-self-files';
import {ownedSelfTransactionContextSchema,buildOwnedSelfTransactionRequest,reviewOwnedSelfTransactionRequest,ownedSelfTransactionRequestSchema,
 ownedSelfTransactionResponseSchema,verifyFreshOwnedSelfTransactionResponse,inspectHistoricalOwnedSelfTransactionResponse} from '../core/hinkal-owned-self-transaction';
import {offlineOwnedSelfHinkalProofResultSchema,offlineOwnedSelfHinkalRetainedResultSchema} from './hinkal-proof-result';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';

const hash=z.string().regex(/^0x[0-9a-f]{64}$/),rawHash=z.string().regex(/^[0-9a-f]{64}$/),scope=z.enum(['owned-self-hinkal-transaction','owned-self-hinkal-withdrawal-transaction','owned-self-hinkal-swap-transaction']),commands=z.discriminatedUnion('action',[
 z.object({scope,action:z.literal('inspect')}).strict(),z.object({scope,action:z.literal('sign'),password:z.string().max(256),fingerprint:hash,consent:z.literal(true)}).strict(),
 z.object({scope,action:z.literal('recover'),fingerprint:hash,consent:z.literal(true)}).strict()]);
const pinsSchema=z.object({protocolRequestSHA256:rawHash,accountSHA256:rawHash,vaultSHA256:rawHash,protocolRecoverySHA256:rawHash,protocolResultSHA256:rawHash,contextSHA256:rawHash}).strict();
const retainedSchema=z.object({kind:z.literal('drivekey-owned-self-hinkal-transaction-retained-result'),version:z.literal(1),mainnetAuthority:z.literal(false),pins:pinsSchema,
 request:ownedSelfTransactionRequestSchema,response:ownedSelfTransactionResponseSchema}).strict();
const node='/opt/drivekey/node/bin/node',parser='/opt/drivekey/drivekey-hinkal-owned-self-public-parser.cjs',accountParser='/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs',
 proof='/opt/drivekey/drivekey-hinkal-proof-worker.cjs',key='/opt/drivekey/drivekey-hinkal-proof-preparation-key-worker.cjs';
const paymentInputs=['unsigned-owned-self-hinkal-payment.json','hinkal-account.json','vault-multi-encrypted.json','owned-self-hinkal-recovery.json','owned-self-hinkal-offline-result.json','owned-self-hinkal-transaction-context.json'] as const;
const paymentFiles={request:'unsigned-owned-self-hinkal-transaction.json',started:'owned-self-hinkal-transaction-started.json',retained:'owned-self-hinkal-transaction-result.json',response:'signed-owned-self-hinkal-transaction.json'};
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex'),frame=(v:unknown)=>Buffer.from(JSON.stringify(v)),json=(b:Buffer)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b),32768);

export async function offlineOwnedSelfHinkalTransactionAction(input:unknown,directory:string,backupGuard?:UsbVerifiedBackupGuard){
 const command=commands.parse(input);await assertOfflineEnvironment();
 const isWithdrawal=command.scope==='owned-self-hinkal-withdrawal-transaction',isSwap=command.scope==='owned-self-hinkal-swap-transaction';
 const operationFiles=isSwap?OWNED_SELF_SWAP_FILES:isWithdrawal?OWNED_SELF_WITHDRAWAL_FILES:undefined;
 const inputs=operationFiles?[operationFiles.request,paymentInputs[1],paymentInputs[2],operationFiles.recovery,
  operationFiles.result,operationFiles.transactionContext] as const:paymentInputs;
 const files=operationFiles?{request:operationFiles.transactionRequest,started:operationFiles.transactionStarted,
  retained:operationFiles.transactionResult,response:operationFiles.transactionResponse}:paymentFiles;
 const requestSchema=isSwap?ownedSelfHinkalSwapRequestSchema:isWithdrawal?ownedSelfHinkalWithdrawalRequestSchema:ownedSelfHinkalPaymentRequestSchema;
 const publicDataSchema=z.object({request:requestSchema,recovery:ownedSelfHinkalRecoverySchema,context:ownedSelfTransactionContextSchema}).strict();
 const read=()=>Promise.all(inputs.map(name=>readBoundedExchangeBytes(directory,name))),bytes=await read();
 try{
  if(bytes[0].length>16384||bytes[3].length>2048||bytes[5].length>4096)throw Error('Bounded exact Self transaction media required.');
  const payload=frame({kind:'drivekey-owned-self-public-parse',version:1,requestBase64:bytes[0].toString('base64'),recoveryBase64:bytes[3].toString('base64'),transactionContextBase64:bytes[5].toString('base64')});let parsed:Buffer|undefined;
  let publicData:z.infer<typeof publicDataSchema>;
  try{parsed=await runSandbox({node,program:parser,args:[],inputLimit:32768,outputLimit:32768,timeoutMs:20000,heapMb:128},payload);
   publicData=publicDataSchema.parse(json(parsed));
  }finally{payload.fill(0);parsed?.fill(0);}
  const {account}=await parseHinkalAccountBytes(node,accountParser,bytes[1]),vault=await parseHinkalEncryptedVaultBytes(node,accountParser,bytes[2]),protocolRetained=offlineOwnedSelfHinkalRetainedResultSchema.parse(json(bytes[4])),
   pins=pinsSchema.parse({protocolRequestSHA256:sha(bytes[0]),accountSHA256:sha(bytes[1]),vaultSHA256:sha(bytes[2]),protocolRecoverySHA256:sha(bytes[3]),protocolResultSHA256:sha(bytes[4]),contextSHA256:sha(bytes[5])}),
   protocol={request:publicData.request,response:protocolRetained.result.response,bundle:protocolRetained.result.bundle,spendingPublicKey:account.spendingPublicKey,pins},q=publicData.request,c=publicData.context;
  if(q.accountId!==hinkalAccountId(account)||q.owner!==account.owner||q.deviceId!==account.deviceId||q.owner!==getAddress(vault.public.evmAddress)||q.deviceId!==vault.public.deviceId||
   publicData.recovery.requestSHA256!==pins.protocolRequestSHA256||publicData.recovery.accountSHA256!==pins.accountSHA256||publicData.recovery.fingerprint!==c.protocolFingerprint||
   protocolRetained.requestSHA256!==pins.protocolRequestSHA256||protocolRetained.accountSHA256!==pins.accountSHA256||protocolRetained.vaultSHA256!==pins.vaultSHA256||protocolRetained.recoverySHA256!==pins.protocolRecoverySHA256||
   protocolRetained.result.accountId!==q.accountId||protocolRetained.result.fingerprint!==c.protocolFingerprint)
   throw Error('Exact Self EVM protocol source, account, vault and recovery required.');
  const unchanged=async()=>{const again=await read();try{if(again.some((b,i)=>!b.equals(bytes[i])))throw Error('Self transaction inputs changed.');}finally{for(const b of again)b.fill(0);}};
  const verifyPairings=async()=>{let verify:Buffer|undefined,checked:Buffer|undefined;try{verify=frame({kind:'drivekey-offline-owned-self-hinkal-proof-verification',version:1,account,request:q,result:protocolRetained.result});checked=await runPrivateHinkalProofSandbox({node,program:proof},verify);
    if(qualificationDigest(offlineOwnedSelfHinkalProofResultSchema.parse(json(checked)))!==qualificationDigest(protocolRetained.result))throw Error('Self pairing verification changed exact media.');
   }finally{verify?.fill(0);checked?.fill(0);}};
  const exists=await Promise.all([files.retained,files.started,files.request,files.response].map(name=>exchangeEntryExists(directory,name)));
  const publish=async(name:string,output:Buffer)=>{if(await exchangeEntryExists(directory,name)){const old=await readBoundedExchangeBytes(directory,name);try{if(!old.equals(output))throw Error('Existing Self EVM export differs; preserve it.');}finally{old.fill(0);}}else await writeBoundedExchangeBytesNoReplace(directory,name,output);};
  if(exists[0]){
   const saved=await readBoundedExchangeBytes(directory,files.retained);
   try{const retained=retainedSchema.parse(json(saved));if(qualificationDigest(retained.pins)!==qualificationDigest(pins)||qualificationDigest(retained.request.context)!==qualificationDigest(c))throw Error('Retained Self transaction source changed.');
    const verified=await inspectHistoricalOwnedSelfTransactionResponse(retained.response,retained.request,protocol);
    if(command.action==='inspect')return{inspection:{state:'recoverable',canSign:false,canRecover:true,review:{action:command.scope,owner:q.owner,fingerprint:retained.request.fingerprint},message:'Verify and export the retained transaction without signing again.'}};
    if(command.fingerprint!==retained.request.fingerprint)throw Error('Self EVM recovery fingerprint differs.');
    await verifyPairings();await assertOfflineEnvironment();await unchanged();
    const again=await readBoundedExchangeBytes(directory,files.retained);try{if(!again.equals(saved))throw Error('Retained Self EVM result changed.');}finally{again.fill(0);}
    const requestBytes=frame(retained.request),responseBytes=frame(verified.response);try{await publish(files.request,requestBytes);await assertOfflineEnvironment();await unchanged();await publish(files.response,responseBytes);}finally{requestBytes.fill(0);responseBytes.fill(0);}
    return{fingerprint:retained.request.fingerprint,responseFile:files.response,mainnetAuthority:false,message:'Exact retained unfunded Self transaction exported. No new signature or transaction submission.'};
   }finally{saved.fill(0);}
  }
  if(command.action==='recover')throw Error('No complete retained Self EVM transaction exists.');
  if(exists.slice(1).some(Boolean)){
   if(command.action==='inspect')return{inspection:{state:'blocked',canSign:false,review:{action:command.scope,owner:q.owner,fingerprint:hash.parse('0x'+'00'.repeat(32))},message:'An earlier Self EVM attempt is incomplete. Preserve files; no automatic retry.'}};
   throw Error('Earlier Self EVM attempt needs reconciliation; no automatic retry.');
  }
  const request=await buildOwnedSelfTransactionRequest(c,protocol),reviewed=await reviewOwnedSelfTransactionRequest(request,protocol),{request:_,...display}=reviewed;
  await unchanged();
  if(command.action==='inspect')return{inspection:{state:'ready',canSign:true,review:{action:command.scope,...display},message:'Unfunded local Self transaction only. Both proofs will be independently checked before the EVM key process.'}};
  if(command.fingerprint!==request.fingerprint||!backupGuard)throw Error('Exact Self EVM second approval and verified backup required.');
  await backupGuard(bytes[2]);await assertOfflineEnvironment();await unchanged();
  let requestBytes:Buffer|undefined,started:Buffer|undefined,signing:Buffer|undefined,signed:Buffer|undefined;
  try{
   requestBytes=frame(request);await writeBoundedExchangeBytesNoReplace(directory,files.request,requestBytes);
   started=frame({kind:'drivekey-owned-self-hinkal-transaction-started',version:1,fingerprint:request.fingerprint,pins});await writeBoundedExchangeBytesNoReplace(directory,files.started,started);
   await verifyPairings();await assertOfflineEnvironment();await unchanged();await reviewOwnedSelfTransactionRequest(request,protocol);
   signing=frame({kind:'drivekey-offline-owned-self-hinkal-transaction-signing',version:1,requestBase64:requestBytes.toString('base64'),protocolRequestBase64:bytes[0].toString('base64'),accountBase64:bytes[1].toString('base64'),protocolResultBase64:bytes[4].toString('base64'),vault,password:command.password,fingerprint:command.fingerprint});command.password='';
   signed=await runPrivateHinkalPreparationSandbox({node,program:key},signing);signing.fill(0);
   const verified=await verifyFreshOwnedSelfTransactionResponse(json(signed),request,protocol);await backupGuard(bytes[2]);await assertOfflineEnvironment();await unchanged();await reviewOwnedSelfTransactionRequest(request,protocol);
   const retained=frame({kind:'drivekey-owned-self-hinkal-transaction-retained-result',version:1,mainnetAuthority:false,pins,request,response:verified.response});try{await writeBoundedExchangeBytesNoReplace(directory,files.retained,retained);}finally{retained.fill(0);}
   const output=frame(verified.response);try{await assertOfflineEnvironment();await unchanged();await publish(files.response,output);}finally{output.fill(0);}
   return{fingerprint:request.fingerprint,responseFile:files.response,mainnetAuthority:false,message:'Exact unfunded Self EVM transaction signed and retained. No transaction was submitted.'};
  }finally{requestBytes?.fill(0);started?.fill(0);signing?.fill(0);signed?.fill(0);command.password='';}
 }finally{for(const b of bytes)b.fill(0);if(command.action==='sign')command.password='';}
}
