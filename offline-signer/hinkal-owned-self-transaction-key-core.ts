// Fixed unfunded Self EVM purpose, called only after the trusted offline service
// verifies both pairings over the same retained bytes in the separate prover.
// This JIT-less child independently binds raw media, genuine account/vault,
// protocol signature, exact transaction and explicit second review fingerprint.
import {createHash} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import {z} from 'zod';
import {Transaction,getAddress,getBytes} from 'ethers';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {verifyHinkalAccount} from '../core/hinkal-account';
import {qualificationDigest} from '../core/qualification-budget';
import {reviewOwnedSelfTransactionRequest,ownedSelfTransactionApproval,verifyFreshOwnedSelfTransactionResponse} from '../core/hinkal-owned-self-transaction';
import {offlineOwnedSelfHinkalRetainedResultSchema} from './hinkal-proof-result';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession,HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';

const encoded=z.string().min(4).max(87384),schema=z.object({kind:z.literal('drivekey-offline-owned-self-hinkal-transaction-signing'),version:z.literal(1),
 requestBase64:encoded,protocolRequestBase64:encoded,accountBase64:encoded,protocolResultBase64:encoded,vault:z.unknown(),password:z.string().max(256),fingerprint:z.string().regex(/^0x[0-9a-f]{64}$/)}).strict();
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
function decode(value:string,maximum:number){
 if(value.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('Canonical Self transaction media required.');
 const b=Buffer.from(value,'base64');if(!b.length||b.length>maximum||b.toString('base64')!==value){b.fill(0);throw Error('Bounded Self transaction media required.');}return b;
}
const json=(b:Buffer)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b),65536);
export async function signOfflineOwnedSelfHinkalTransaction(input:unknown){
 if(process.platform!=='linux'||process.argv[1]!=='/worker.cjs'||process.getuid?.()!==65534||!process.execArgv.includes('--jitless')||!process.execArgv.includes('--no-addons')||Object.values(networkInterfaces()).flat().some(n=>n&&!n.internal))
  throw Error('Self EVM signing requires the confined offline Linux key worker.');
 const command=schema.parse(structuredClone(input)),buffers:Buffer[]=[];
 let session:Awaited<ReturnType<typeof createHinkalSpendingSession>>|undefined,solSecret:Uint8Array|undefined;
 try{
  const read=(v:string,max:number)=>{const b=decode(v,max);buffers.push(b);return b;},requestBytes=read(command.requestBase64,32768),protocolBytes=read(command.protocolRequestBase64,16384),accountBytes=read(command.accountBase64,32768),resultBytes=read(command.protocolResultBase64,32768),
   retained=offlineOwnedSelfHinkalRetainedResultSchema.parse(json(resultBytes)),verified=await verifyHinkalAccount(json(accountBytes)),account=verified.account,vault=multiVaultSchema.parse(command.vault),
   protocol={request:json(protocolBytes),response:retained.result.response,bundle:retained.result.bundle,spendingPublicKey:account.spendingPublicKey,
    pins:{protocolRequestSHA256:sha(protocolBytes),accountSHA256:sha(accountBytes),protocolResultSHA256:sha(resultBytes)}};
  if(retained.accountSHA256!==protocol.pins.accountSHA256||retained.requestSHA256!==protocol.pins.protocolRequestSHA256||retained.result.accountId!==verified.accountId)
   throw Error('Exact retained Self account and request bytes required.');
  const request=json(requestBytes),first=await reviewOwnedSelfTransactionRequest(request,protocol),context=first.request.context;
  if(first.fingerprint!==command.fingerprint||context.accountId!==verified.accountId||context.owner!==account.owner||context.deviceId!==account.deviceId||
   context.owner!==getAddress(vault.public.evmAddress)||context.deviceId!==vault.public.deviceId||retained.result.fingerprint!==context.protocolFingerprint)
   throw Error('Exact Self EVM account, vault and explicit approval required.');
  const born=Date.now(),mono=performance.now(),current=()=>{const at=Date.now(),steady=performance.now();if(at<born||steady<mono||at-born>=90000||steady-mono>=90000||at<context.observedAtMs||at>=context.expiresAtMs)throw Error('Self EVM key approval expired.');};current();
  const keys=await unlockMultiVault(vault,command.password),storage=Object.getOwnPropertyDescriptor(keys.sol,'_keypair')?.value,secret=storage&&Object.getOwnPropertyDescriptor(storage,'secretKey')?.value;
  if(!(secret instanceof Uint8Array)||secret.byteLength!==64)throw Error('Unsupported decrypted key storage.');solSecret=secret;
  if(getAddress(keys.evm.address)!==context.owner)throw Error('Unlocked Self EVM wallet differs.');current();
  session=await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)),context.owner);
  if(qualificationDigest(session.spendingPublicKey)!==qualificationDigest(account.spendingPublicKey))throw Error('Enrolled Self spending identity differs.');
  // The reviewed request and protocol are private snapshots decoded by this
  // worker. Signing uses only their immutable strings. Check currentness
  // between signatures and verify the complete response before returning it.
  current();
  const rawSignedTransaction=await keys.evm.signTransaction(Transaction.from(first.request.unsignedTransaction));current();
  const approvalSignature=await keys.evm.signMessage(ownedSelfTransactionApproval(first.fingerprint));current();
  const response={kind:'drivekey-owned-self-hinkal-transaction-response',version:1,chainId:1,mainnetAuthority:false,requestId:context.contextId,deviceId:context.deviceId,
   accountId:context.accountId,owner:context.owner,fork:context.fork,fingerprint:first.fingerprint,signedAt:new Date().toISOString(),rawSignedTransaction,transactionHash:Transaction.from(rawSignedTransaction).hash,approvalSignature};
  const checked=await verifyFreshOwnedSelfTransactionResponse(response,first.request,protocol);current();return checked.response;
 }finally{session?.dispose();solSecret?.fill(0);for(const b of buffers)b.fill(0);command.password='';command.requestBase64='';command.protocolRequestBase64='';command.accountBase64='';command.protocolResultBase64='';}
}
