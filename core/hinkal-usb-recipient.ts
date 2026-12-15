// Current-vault receiving metadata. This signature cannot authorize spending.
// Legacy Windows recipient V1 and its fixed identity are unchanged.
import {createHash} from 'node:crypto';
import {getAddress,keccak256,Signature,toUtf8Bytes,verifyMessage} from 'ethers';
import {z} from 'zod';
import {controlledRecipientBindingBodySchema,controlledRecipientRequestSchema} from './hinkal-controlled-recipient-protocol';
import {hinkalAccountId,verifyHinkalAccount} from './hinkal-account';
import {multiPublicSchema} from './multi-public-schema';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';

const hash=z.string().regex(/^[a-f0-9]{64}$/),digest=z.string().regex(/^0x[a-f0-9]{64}$/);
export const HINKAL_USB_RECIPIENT_DISCLOSURE='This file links the private receiving address to your public wallet. Share it only with the intended sender. It cannot authorize a transaction.';
export const usbRecipientRequestSchema=controlledRecipientRequestSchema.extend({
  kind:z.literal('drivekey-hinkal-usb-recipient-export'),version:z.literal(2),
  purpose:z.literal('current-vault-receiving-details-only'),runtimeSHA256:hash,
  viewingDisclosure:z.literal(HINKAL_USB_RECIPIENT_DISCLOSURE),accountId:digest,
}).strict();
export type UsbRecipientRequest=z.infer<typeof usbRecipientRequestSchema>;
export const usbRecipientBindingBodySchema=controlledRecipientBindingBodySchema.extend({
  version:z.literal(2),provenance:z.literal('drivekey-linux-offline-usb'),runtimeSHA256:hash,
  requestFingerprint:digest,legacyComparison:z.literal('no-legacy-binding'),
}).strict();
export const usbRecipientBindingSchema=usbRecipientBindingBodySchema.extend({ownerAttestation:z.string().regex(/^0x[0-9a-fA-F]{130}$/)}).strict();
export type UsbRecipientBinding=z.infer<typeof usbRecipientBindingSchema>;
export type UsbRecipientProvenance={runtimeSHA256:string;utilitySHA256:string};
/** Parse the existing installed candidate-inputs artifact, not a new trust file. */
export function usbRecipientProvenanceFromManifest(input:unknown):UsbRecipientProvenance{
  const manifest=z.object({kind:z.literal('drivekey-candidate-inputs'),schemaVersion:z.literal(1),profile:z.literal('ethereum-solana-hinkal-usb-v1'),
    pinnedNode:z.object({version:z.literal('v22.23.3'),sha256:hash}).strict(),artifacts:z.record(z.unknown())}).passthrough().parse(input);
  const worker=z.object({sha256:hash,entry:z.literal('offline-signer/hinkal-recipient-key-worker.ts')}).passthrough()
    .parse(manifest.artifacts['opt/drivekey/drivekey-hinkal-recipient-key-worker.cjs']);
  return{runtimeSHA256:manifest.pinnedNode.sha256,utilitySHA256:worker.sha256};
}
export function usbRecipientPublicDocumentSHA256(input:unknown){
  return createHash('sha256').update(JSON.stringify(multiPublicSchema.parse(input))).digest('hex');
}
export function usbRecipientFingerprint(input:unknown){
  return '0x'+createHash('sha256').update(JSON.stringify(['DriveKey current USB receiving request v2',usbRecipientRequestSchema.parse(input)])).digest('hex');
}
export function validateUsbRecipientRequest(input:unknown,now=Date.now()){
  const r=usbRecipientRequestSchema.parse(input);
  if(!Number.isSafeInteger(now)||now<r.createdAtMs||now>=r.expiresAtMs||r.expiresAtMs-r.createdAtMs!==600000)
    throw Error('USB receiving approval expired or has an invalid clock.');
  return r;
}
export function usbRecipientBindingMessage(input:unknown){
  const body=usbRecipientBindingBodySchema.parse(input);
  return 'DriveKey current USB receiving details v2\n'+keccak256(toUtf8Bytes(JSON.stringify(body)))+'\nReceiving metadata only. No transaction authorization.';
}
export async function verifyUsbRecipientBinding(input:unknown){
  const binding=usbRecipientBindingSchema.parse(input),{ownerAttestation,...body}=binding;
  const signature=Signature.from(ownerAttestation);
  if(signature.serialized.toLowerCase()!==ownerAttestation.toLowerCase()||
    getAddress(verifyMessage(usbRecipientBindingMessage(body),signature))!==binding.owner)
    throw Error('USB private receiving ownership signature is invalid.');
  const details=await parseHinkalPrivateRecipient(binding.recipientInfo);
  if(details.recipientInfo!==binding.recipientInfo)throw Error('Noncanonical USB receiving details.');
  return binding;
}
/** Public cryptographic/context validation, never an admission issuer. */
export async function verifyUsbRecipientContext(input:unknown,publicInput:unknown,accountInput:unknown,session:string,provenance:UsbRecipientProvenance){
  const binding=await verifyUsbRecipientBinding(input),pub=multiPublicSchema.parse(publicInput);
  const {account}=await verifyHinkalAccount(accountInput);
  if(binding.session!==session||binding.owner!==getAddress(pub.evmAddress)||binding.solanaAddress!==pub.solanaAddress||
    binding.deviceId!==pub.deviceId||binding.publicDocumentSHA256!==usbRecipientPublicDocumentSHA256(pub)||
    account.owner!==binding.owner||account.deviceId!==binding.deviceId||binding.accountId!==hinkalAccountId(account)||
    binding.spendingPublicKey.some((point,i)=>point!==account.spendingPublicKey[i])||
    binding.runtimeSHA256!==provenance.runtimeSHA256||binding.utilitySHA256!==provenance.utilitySHA256)
    throw Error('USB receiving account, identity, session or installed worker differs.');
  return binding;
}
export async function verifyUsbRecipientExport(input:unknown,requestInput:unknown,publicInput:unknown,account:unknown,provenance:UsbRecipientProvenance,now=Date.now()){
  const request=validateUsbRecipientRequest(requestInput,now);
  const binding=await verifyUsbRecipientContext(input,publicInput,account,request.session,provenance);
  const at=Date.parse(binding.createdAt);
  if(binding.requestId!==request.requestId||binding.requestFingerprint!==usbRecipientFingerprint(request)||binding.accountId!==request.accountId||
    binding.owner!==request.owner||binding.deviceId!==request.deviceId||binding.solanaAddress!==request.solanaAddress||
    binding.publicDocumentSHA256!==request.publicDocumentSHA256||binding.runtimeSHA256!==request.runtimeSHA256||
    binding.utilitySHA256!==request.utilitySHA256||at<request.createdAtMs||at>=request.expiresAtMs||at>now)
    throw Error('USB receiving response differs from its exact approved request.');
  return binding;
}
