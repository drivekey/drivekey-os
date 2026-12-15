import {randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {getAddress} from 'ethers';
import {CONTROLLED_RECIPIENT} from '../core/hinkal-controlled-recipient-protocol';
import {HINKAL_USB_RECIPIENT_DISCLOSURE,usbRecipientFingerprint,usbRecipientPublicDocumentSHA256,usbRecipientRequestSchema,verifyUsbRecipientContext} from '../core/hinkal-usb-recipient';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists,readBoundedExchangeBytes,writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {parseHinkalAccountBytes,parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {parseUsbRecipientBinding,parseUsbRecipientRequest,exportIsolatedUsbRecipient} from './hinkal-recipient-isolation';
import {usbRecipientExecutionProvenance} from './hinkal-recipient-provenance';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';

export const USB_RECIPIENT_FILES=Object.freeze({request:'hinkal-recipient-request.json',binding:'hinkal-private-recipient-binding.json'});
const base={scope:z.literal('hinkal-recipient')};
const command=z.discriminatedUnion('action',[
  z.object({...base,action:z.literal('prepare')}).strict(),z.object({...base,action:z.literal('inspect')}).strict(),z.object({...base,action:z.literal('verify')}).strict(),
  z.object({...base,action:z.literal('export'),fingerprint:z.string().regex(/^0x[a-f0-9]{64}$/),consent:z.literal(true),password:z.string().max(256)}).strict(),
]);
const node='/opt/drivekey/node/bin/node',accountParser='/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs';
const parser='/opt/drivekey/drivekey-hinkal-recipient-public-parser.cjs',worker='/opt/drivekey/drivekey-hinkal-recipient-key-worker.cjs';
export async function hinkalRecipientOfflineAction(input:unknown,directory:string,backupGuard?:UsbVerifiedBackupGuard){
  const c=command.parse(input);await assertOfflineEnvironment();
  const accountBytes=await readBoundedExchangeBytes(directory,'hinkal-account.json'),vaultBytes=await readBoundedExchangeBytes(directory,'vault-multi-encrypted.json');
  const {account,accountId}=await parseHinkalAccountBytes(node,accountParser,accountBytes),vault=await parseHinkalEncryptedVaultBytes(node,accountParser,vaultBytes);
  if(account.owner!==getAddress(vault.public.evmAddress)||account.deviceId!==vault.public.deviceId)throw Error('Receiving account belongs to another vault.');
  const provenance=await usbRecipientExecutionProvenance(node,worker);
  const unchanged=async()=>{
    await assertOfflineEnvironment();
    if(!accountBytes.equals(await readBoundedExchangeBytes(directory,'hinkal-account.json'))||!vaultBytes.equals(await readBoundedExchangeBytes(directory,'vault-multi-encrypted.json'))||
      JSON.stringify(provenance)!==JSON.stringify(await usbRecipientExecutionProvenance(node,worker)))throw Error('Receiving account, vault or installed worker changed.');
  };
  await unchanged();
  if(c.action==='verify'){
    const bytes=await readBoundedExchangeBytes(directory,USB_RECIPIENT_FILES.binding),binding=await parseUsbRecipientBinding(node,parser,bytes);
    await verifyUsbRecipientContext(binding,vault.public,account,CONTROLLED_RECIPIENT.session,provenance);await unchanged();
    if(!bytes.equals(await readBoundedExchangeBytes(directory,USB_RECIPIENT_FILES.binding)))throw Error('Receiving file changed during verification.');
    return{accountId,spendingAuthorized:false,message:'Private receiving details match this enrolled wallet and installed USB worker.'};
  }
  if(c.action==='prepare'){
    if(await exchangeEntryExists(directory,USB_RECIPIENT_FILES.binding))throw Error('Existing receiving file will not be overwritten.');
    const now=Date.now(),request=usbRecipientRequestSchema.parse({kind:'drivekey-hinkal-usb-recipient-export',version:2,purpose:'current-vault-receiving-details-only',
      role:'recipient',session:CONTROLLED_RECIPIENT.session,requestId:randomUUID(),deviceId:account.deviceId,vaultCreatedAt:vault.public.createdAt,owner:account.owner,
      solanaAddress:vault.public.solanaAddress,chainId:1,keyProfile:account.keyProfile,privateAssets:['ETH','USDC'],challenge:'0x'+randomBytes(32).toString('hex'),
      createdAtMs:now,expiresAtMs:now+600000,publicDocumentSHA256:usbRecipientPublicDocumentSHA256(vault.public),...provenance,viewingDisclosure:HINKAL_USB_RECIPIENT_DISCLOSURE,accountId});
    await unchanged();await writeBoundedExchangeBytesNoReplace(directory,USB_RECIPIENT_FILES.request,Buffer.from(JSON.stringify(request,null,2)+'\n'));
    return{fingerprint:usbRecipientFingerprint(request),spendingAuthorized:false,message:'Receiving request prepared. Review its wallet identity and privacy disclosure before export.'};
  }
  const requestBytes=await readBoundedExchangeBytes(directory,USB_RECIPIENT_FILES.request),request=await parseUsbRecipientRequest(node,parser,requestBytes);
  const fresh=()=>{
    const now=Date.now();
    if(now<request.createdAtMs||now>=request.expiresAtMs||request.accountId!==accountId||request.owner!==account.owner||request.deviceId!==account.deviceId||
      request.solanaAddress!==vault.public.solanaAddress||request.vaultCreatedAt!==vault.public.createdAt||request.session!==CONTROLLED_RECIPIENT.session||
      request.publicDocumentSHA256!==usbRecipientPublicDocumentSHA256(vault.public)||request.runtimeSHA256!==provenance.runtimeSHA256||request.utilitySHA256!==provenance.utilitySHA256)
      throw Error('Receiving request changed or approval expired.');
  };
  const unchangedRequest=async()=>{await unchanged();fresh();if(!requestBytes.equals(await readBoundedExchangeBytes(directory,USB_RECIPIENT_FILES.request)))throw Error('Receiving request changed during review.');fresh();};
  await unchangedRequest();const fingerprint=usbRecipientFingerprint(request);
  if(c.action==='inspect')return{inspection:{state:'ready',canExport:true,canSign:false,review:{action:'hinkal-recipient',owner:account.owner,accountId,fingerprint,
    session:request.session,expiresAt:new Date(request.expiresAtMs).toISOString(),disclosure:HINKAL_USB_RECIPIENT_DISCLOSURE,outputFile:USB_RECIPIENT_FILES.binding}}};
  if(c.fingerprint!==fingerprint)throw Error('Receiving approval changed.');
  if(await exchangeEntryExists(directory,USB_RECIPIENT_FILES.binding))throw Error('Existing receiving file will not be overwritten.');
  await backupGuard?.(vaultBytes);await unchangedRequest();
  const binding=await exportIsolatedUsbRecipient(node,worker,request,account,vault,c.password,fingerprint,provenance);
  await unchangedRequest();await backupGuard?.(vaultBytes);await unchangedRequest();
  await writeBoundedExchangeBytesNoReplace(directory,USB_RECIPIENT_FILES.binding,Buffer.from(JSON.stringify(binding,null,2)+'\n'));
  return{accountId,spendingAuthorized:false,message:'Private receiving details saved. Share this attested address only with the intended sender.'};
}
