// Fixed nonfinancial recipient metadata purpose. No transaction or role selector.
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {getAddress,keccak256,toUtf8Bytes,verifyMessage} from 'ethers';
import {verifyHinkalEnrollment,hinkalEnrollmentFingerprint,hinkalAccountId,verifyHinkalAccount,hinkalAccountSchema} from './hinkal-account';
import {hinkalViewingExportFingerprint,hinkalViewingAccessSchema,verifyHinkalViewingAccess} from './hinkal-viewing-access';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import legacy from './hinkal-controlled-recipient-legacy.json';
export const CONTROLLED_RECIPIENT=Object.freeze({role:'recipient',session:'8e6394cc-f233-49e1-b531-2fd56340bb16',ethereum:'0xd8DC4b71Ce24b35E8c81420Fe22DEe934D36b989',solana:'8KwGr3zPKzqjH3QqcCx3WLdTsg44g9Qcu4kx3sJf6N5z',sid:'S-1-5-21-3014944778-3721250244-1594049990-1001',runtimeSHA256:'6c2c4171cffbd96e3454b78c5d345fac6ff75702411e2a569ad53bd9f860cd20',legacy:Object.freeze(legacy)});
export type ControlledRecipientPolicy=Readonly<{ethereum:string;solana:string;session:string;legacy?:{recipient:string;recipientInfo:string;recipientBindingSignature:string}}>;
export const controlledRecipientSHA256=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex');
const hash=z.string().regex(/^[a-f0-9]{64}$/),uuid=z.string().uuid();
export const controlledRecipientRequestSchema=z.object({
 kind:z.literal('drivekey-hinkal-controlled-recipient-metadata'),version:z.literal(1),purpose:z.literal('enroll-and-view-fixed-foreign-recipient'),
 role:z.literal('recipient'),session:uuid,requestId:uuid,deviceId:uuid,vaultCreatedAt:z.string().datetime(),owner:z.string().transform(getAddress),solanaAddress:z.string().max(44),
 chainId:z.literal(1),keyProfile:z.literal('hinkal-sdk-v1'),privateAssets:z.tuple([z.literal('ETH'),z.literal('USDC')]),
 challenge:z.string().regex(/^0x[a-f0-9]{64}$/),createdAtMs:z.number().int().safe().nonnegative(),expiresAtMs:z.number().int().safe().nonnegative(),
 publicDocumentSHA256:hash,utilitySHA256:hash,runtimeSHA256:z.literal(CONTROLLED_RECIPIENT.runtimeSHA256),
 viewingDisclosure:z.literal('Online viewing access reveals balances and links activity; it cannot sign spending transactions.'),
}).strict();
export type ControlledRecipientRequest=z.infer<typeof controlledRecipientRequestSchema>;
export function controlledRecipientEnrollment(r:ControlledRecipientRequest){return {kind:'drivekey-hinkal-enrollment' as const,version:1 as const,chainId:1 as const,keyProfile:r.keyProfile,requestId:r.requestId,deviceId:r.deviceId,owner:r.owner,challenge:r.challenge,createdAtMs:r.createdAtMs,expiresAtMs:r.expiresAtMs};}
export function controlledRecipientViewingRequest(r:ControlledRecipientRequest,accountId:string){return {...controlledRecipientEnrollment(r),kind:'drivekey-hinkal-viewing-export' as const,accountId,acknowledgement:r.viewingDisclosure};}
export function controlledRecipientFingerprint(input:unknown){const r=controlledRecipientRequestSchema.parse(input);return controlledRecipientSHA256(JSON.stringify(['DriveKey fixed controlled recipient metadata request v1',r]));}
export function validateControlledRecipientRequest(input:unknown,now=Date.now(),policy:ControlledRecipientPolicy=CONTROLLED_RECIPIENT){
 const r=controlledRecipientRequestSchema.parse(input);
 if(r.session!==policy.session||r.owner!==getAddress(policy.ethereum)||r.solanaAddress!==policy.solana||!Number.isSafeInteger(now)||now<r.createdAtMs||now>=r.expiresAtMs||r.expiresAtMs-r.createdAtMs!==600000)throw Error('Fixed recipient, local purpose or metadata request lifetime differs');
 return r;
}
const field=z.string().regex(/^(0|[1-9][0-9]{0,77})$/),digest=z.string().regex(/^0x[a-f0-9]{64}$/);
export const controlledRecipientBindingBodySchema=z.object({
 kind:z.literal('drivekey-hinkal-controlled-recipient-binding'),version:z.literal(1),role:z.literal('recipient'),session:uuid,
 requestId:uuid,requestFingerprint:hash,owner:z.string().transform(getAddress),solanaAddress:z.string().max(44),deviceId:uuid,
 accountId:digest,chainId:z.literal(1),keyProfile:z.literal('hinkal-sdk-v1'),privateAssets:z.tuple([z.literal('ETH'),z.literal('USDC')]),
 spendingPublicKey:z.tuple([field,field]),recipientInfo:z.string().max(512),createdAt:z.string().datetime(),
 publicDocumentSHA256:hash,utilitySHA256:hash,runtimeSHA256:z.literal(CONTROLLED_RECIPIENT.runtimeSHA256),
 legacyComparison:z.enum(['no-legacy-binding','matches-current-session','not-matching-current-session-fresh-details']),
 oldNotesRecovered:z.literal(false),financialTransactionsAuthorized:z.literal(false),
}).strict();
export const controlledRecipientBindingSchema=controlledRecipientBindingBodySchema.extend({ownerAttestation:z.string().regex(/^0x[0-9a-fA-F]{130}$/)}).strict();
export function controlledRecipientBindingMessage(body:unknown){const b=controlledRecipientBindingBodySchema.parse(body);return 'DriveKey fixed controlled recipient binding v1\n'+keccak256(toUtf8Bytes(JSON.stringify(b)))+'\nReceiving details and viewing metadata only. No transaction authorization.';}
export const controlledRecipientOutputSchema=z.object({account:hinkalAccountSchema,viewing:hinkalViewingAccessSchema,binding:controlledRecipientBindingSchema}).strict();
export type ControlledRecipientOutput=z.infer<typeof controlledRecipientOutputSchema>;
export async function verifyControlledRecipientOutput(input:unknown,request:unknown,policy:ControlledRecipientPolicy=CONTROLLED_RECIPIENT,now=Date.now()){
 const r=validateControlledRecipientRequest(request,now,policy),output=controlledRecipientOutputSchema.parse(input),{account,accountId}=await verifyHinkalAccount(output.account);
 await verifyHinkalEnrollment(account,controlledRecipientEnrollment(r),now);
 if(Date.parse(output.viewing.createdAt)<r.createdAtMs||Date.parse(output.viewing.createdAt)>now||Date.parse(output.viewing.createdAt)>=r.expiresAtMs)throw Error('Viewing export output time differs');
 await verifyHinkalViewingAccess(output.viewing,account);await parseHinkalPrivateRecipient(output.binding.recipientInfo);
 const {ownerAttestation,...body}=output.binding,b=body;
 if(account.owner!==r.owner||account.deviceId!==r.deviceId||account.requestId!==r.requestId||account.requestFingerprint!==hinkalEnrollmentFingerprint(controlledRecipientEnrollment(r))||output.viewing.requestFingerprint!==hinkalViewingExportFingerprint(controlledRecipientViewingRequest(r,accountId))||b.owner!==r.owner||b.solanaAddress!==r.solanaAddress||b.deviceId!==r.deviceId||b.session!==r.session||b.requestId!==r.requestId||b.requestFingerprint!==controlledRecipientFingerprint(r)||b.accountId!==accountId||JSON.stringify(b.spendingPublicKey)!==JSON.stringify(account.spendingPublicKey)||b.utilitySHA256!==r.utilitySHA256||b.publicDocumentSHA256!==r.publicDocumentSHA256||Date.parse(b.createdAt)<r.createdAtMs||Date.parse(b.createdAt)>now||Date.parse(b.createdAt)>=r.expiresAtMs||getAddress(verifyMessage(controlledRecipientBindingMessage(body),ownerAttestation))!==r.owner)throw Error('Controlled recipient public output binding differs');
 return output;
}
export function createProductionControlledRecipientAuthority():never{throw Error('Fixed recipient metadata production authority CLOSED pending independent review and owner handoff');}

