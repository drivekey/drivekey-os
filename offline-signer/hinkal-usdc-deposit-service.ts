import {formatUnits,getAddress} from 'ethers';
import {z} from 'zod';
import {hinkalAccountId} from '../core/hinkal-account';
import {hinkalUsdcDepositResponseSchema,reviewHinkalUsdcDepositStep,verifyHinkalUsdcDepositResponse} from '../core/hinkal-usdc-deposit-review';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists,exchangeSetAsideStamp,readBoundedExchangeBytes,setAsideExchangeEntry,writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {parseHinkalAccountBytes,parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {parseIsolatedHinkalUsdcDeposit,signIsolatedHinkalUsdcDeposit} from './hinkal-usdc-deposit-isolation';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';

const schema=z.discriminatedUnion('action',[
 z.object({scope:z.literal('hinkal-usdc-deposit'),action:z.literal('inspect')}).strict(),
 z.object({scope:z.literal('hinkal-usdc-deposit'),action:z.literal('sign'),password:z.string().max(256),fingerprint:z.string().regex(/^0x[0-9a-f]{64}$/),consent:z.literal(true)}).strict(),
 z.object({scope:z.literal('hinkal-usdc-deposit'),action:z.literal('set-aside'),consent:z.literal(true)}).strict(),
]);
export const HINKAL_USDC_DEPOSIT_FILES=Object.freeze({request:'unsigned-hinkal-usdc-deposit.json',response:'signed-hinkal-usdc-deposit.json'});
export type HinkalUsdcDepositRuntime={node:string;enrollmentParser:string;parser:string;worker:string};
const runtime:HinkalUsdcDepositRuntime={node:'/opt/drivekey/node/bin/node',enrollmentParser:'/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs',
 parser:'/opt/drivekey/drivekey-hinkal-usdc-deposit-public-parser.cjs',worker:'/opt/drivekey/drivekey-hinkal-usdc-deposit-key-worker.cjs'};
export async function hinkalUsdcDepositOfflineAction(input:unknown,directory:string,backupGuard?:UsbVerifiedBackupGuard){
 return hinkalUsdcDepositOfflineActionWithRuntime(input,directory,runtime,backupGuard);
}
/** Explicit synthetic transport entry; imported requests cannot choose workers. */
export async function hinkalUsdcDepositOfflineActionWithRuntime(input:unknown,directory:string,rt:HinkalUsdcDepositRuntime,backupGuard?:UsbVerifiedBackupGuard){
 const c=schema.parse(input);await assertOfflineEnvironment();
 const names=[HINKAL_USDC_DEPOSIT_FILES.request,'hinkal-account.json','vault-multi-encrypted.json'];
 const readInputs=()=>Promise.all(names.map(name=>readBoundedExchangeBytes(directory,name)));
 const [requestBytes,accountBytes,vaultBytes]=await readInputs(),request=await parseIsolatedHinkalUsdcDeposit(rt.node,rt.parser,requestBytes),
  {account}=await parseHinkalAccountBytes(rt.node,rt.enrollmentParser,accountBytes),vault=await parseHinkalEncryptedVaultBytes(rt.node,rt.enrollmentParser,vaultBytes);
 if(account.owner!==getAddress(vault.public.evmAddress)||account.deviceId!==vault.public.deviceId)throw Error('USDC deposit belongs to another enrolled vault.');
 const expected={fundingAddress:vault.public.evmAddress,deviceId:account.deviceId,accountId:hinkalAccountId(account),recipientInfo:request.deposit.recipientInfo};
 const terms=await reviewHinkalUsdcDepositStep(request,expected);
 const unchanged=async()=>{const current=await readInputs();if(![requestBytes,accountBytes,vaultBytes].every((bytes,i)=>bytes.equals(current[i])))throw Error('USDC deposit changed during approval.');};
 await unchanged();
 const t=request.transaction,review={action:request.action,network:terms.executionEnvironment==='owned-mainnet-fork'?'Local Ethereum fork / disposable test wallet / chain 1':'Ethereum mainnet / chain 1',asset:'USDC',decimals:'6',
  fundingAddress:terms.fundingAddress,privateRecipientInfo:terms.recipientInfo,accountId:request.accountId,depositContract:request.deposit.transaction.to,
  tokenContract:terms.token,depositBaseUnits:terms.amountUnits,depositAmount:formatUnits(terms.amountUnits,6)+' USDC',
  permissionBaseUnits:terms.permissionUnits,approvedSpender:terms.spender??'No new permission',transactionTo:t.to,transactionValueWei:'0',
  nonce:BigInt(t.nonce).toString(),gasLimit:BigInt(t.gasLimit).toString(),maximumFeePerGasWei:BigInt(t.maxFeePerGas).toString(),
  maximumPriorityFeePerGasWei:BigInt(t.maxPriorityFeePerGas).toString(),maximumNetworkFeeWei:terms.maximumNetworkFeeWei,
  minimumNativeReserveWei:request.minimumNativeReserveWei,fingerprint:request.fingerprint,expiresAt:new Date(request.expiresAtMs).toISOString(),
  receivingCheck:'The key process independently authenticates this vault’s private receiving details before signing.',
  nextStep:request.action==='deposit'?'Verify the finalized deposit and owned note online.':'Verify finalized allowance online, then prepare a fresh request.'};
 const exists=await exchangeEntryExists(directory,HINKAL_USDC_DEPOSIT_FILES.response);
 // Explicit set-aside only: the earlier response must be complete and carry another request's fingerprint.
 const earlier=async()=>{const bytes=await readBoundedExchangeBytes(directory,HINKAL_USDC_DEPOSIT_FILES.response);
  return hinkalUsdcDepositResponseSchema.parse(parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(bytes),32768)).fingerprint!==request.fingerprint?bytes:null;};
 const other=exists&&c.action!=='sign'?await earlier().catch(()=>null):null;
 if(c.action==='inspect')return{inspection:{state:exists?'existing-response':'ready',canSign:!exists,canSetAside:!!other,review,
  message:exists?'Reconcile the existing response before approving another step.':'Review this one exact approval, revocation or deposit. No other step is approved.'}};
 if(c.action==='set-aside'){
  if(!other)throw Error('Set-aside requires a complete earlier USDC deposit response for a different request. Nothing was moved.');
  await assertOfflineEnvironment();await unchanged();
  if(!other.equals(await readBoundedExchangeBytes(directory,HINKAL_USDC_DEPOSIT_FILES.response)))throw Error('Earlier USDC deposit response changed. Nothing was moved.');
  return{setAside:[await setAsideExchangeEntry(directory,HINKAL_USDC_DEPOSIT_FILES.response,exchangeSetAsideStamp())],
   message:'Earlier USDC deposit response kept under a done- name. Nothing was signed or deleted. Inspect the current request before approving.'};
 }
 if(exists)throw Error('Existing USDC deposit response will not be replaced.');
 if(c.fingerprint!==request.fingerprint)throw Error('USDC deposit changed since review.');
 await backupGuard?.(vaultBytes);await unchanged();await assertOfflineEnvironment();
 const response=await signIsolatedHinkalUsdcDeposit(rt.node,rt.worker,request,account,vault,c.fingerprint,c.password);
 verifyHinkalUsdcDepositResponse(response,request);await assertOfflineEnvironment();await unchanged();await reviewHinkalUsdcDepositStep(request,expected);
 await backupGuard?.(vaultBytes);
 await assertOfflineEnvironment();await reviewHinkalUsdcDepositStep(request,expected);await unchanged();
 if(Date.now()<request.observedAtMs||Date.now()>=request.expiresAtMs)throw Error('USDC deposit approval expired before publication.');
 await writeBoundedExchangeBytesNoReplace(directory,HINKAL_USDC_DEPOSIT_FILES.response,Buffer.from(JSON.stringify(response,null,2)+'\n'));
 return{fingerprint:request.fingerprint,responseFile:HINKAL_USDC_DEPOSIT_FILES.response,
  message:'Exact signed USDC deposit step saved. Return online, explicitly submit once and verify settlement before preparing another step. No funds were sent here.'};
}
