import {z} from 'zod';
import {getBytes,hexlify} from 'ethers';
import {HINKAL_FIELD} from './hinkal-evm-commitments';
import {hinkalLocalProofFingerprint} from './hinkal-local-proof-request';
import type {HinkalJoblessCapsule} from './hinkal-jobless-proof';
const hash=z.string().regex(/^0x[0-9a-f]{64}$/),hex=z.string().regex(/^0x(?:[0-9a-f]{2})+$/);
export const hinkalLocalProofRecoverySchema=z.object({kind:z.literal('drivekey-hinkal-local-proof-recovery'),version:z.literal(1),
  accountId:hash,fingerprint:hash,rootIndex:z.string().regex(/^(0|[1-9][0-9]{0,77})$/),
  salt:hex.length(66),iv:hex.length(26),ciphertext:hex.max(100000)}).strict();
export type HinkalLocalProofRecovery=z.infer<typeof hinkalLocalProofRecoverySchema>;
const domain='DriveKey Hinkal local proof recovery v1';
const bytes=(value:string)=>Uint8Array.from(getBytes(value));
function aad(r:Pick<HinkalLocalProofRecovery,'accountId'|'fingerprint'|'rootIndex'>){return new TextEncoder().encode(JSON.stringify([domain,r.accountId,r.fingerprint,r.rootIndex]));}
async function key(view:string,salt:string){
  if(!/^[1-9][0-9]{0,77}$/.test(view)||BigInt(view)>=HINKAL_FIELD)throw Error('Valid viewing access required');
  const raw=new TextEncoder().encode(view);
  try{const material=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey']);
    return await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(salt),info:new TextEncoder().encode(domain)},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  }finally{raw.fill(0);}
}
export async function sealHinkalLocalProof(capsule:HinkalJoblessCapsule,request:unknown,accountId:string,rootIndex:string,view:string){
  const r={kind:'drivekey-hinkal-local-proof-recovery' as const,version:1 as const,accountId,fingerprint:hinkalLocalProofFingerprint(request),
    rootIndex,salt:hexlify(crypto.getRandomValues(new Uint8Array(32))),iv:hexlify(crypto.getRandomValues(new Uint8Array(12)))};
  const plain=new TextEncoder().encode(JSON.stringify(capsule));
  try{const ciphertext=hexlify(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:bytes(r.iv),additionalData:aad(r)},await key(view,r.salt),plain)));
    const sealed=hinkalLocalProofRecoverySchema.parse({...r,ciphertext});
    if(new TextEncoder().encode(JSON.stringify(sealed)).length>65536)throw Error('Encrypted proof recovery exceeds the offline file import limit');
    return sealed;
  }finally{plain.fill(0);}
}
export async function openHinkalLocalProof(input:unknown,request:unknown,accountId:string,view:string):Promise<{capsule:HinkalJoblessCapsule;rootIndex:string}>{
  const r=hinkalLocalProofRecoverySchema.parse(input);
  if(r.accountId!==accountId||r.fingerprint!==hinkalLocalProofFingerprint(request))throw Error('Recovery file belongs to another account or request');
  const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(r.iv),additionalData:aad(r)},await key(view,r.salt),bytes(r.ciphertext)));
  try{return {capsule:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain)),rootIndex:r.rootIndex};}finally{plain.fill(0);}
}
const prefix='drivekey.hinkal.local-proof.v1.';
export function saveHinkalLocalProof(input:HinkalLocalProofRecovery,storage:Storage=localStorage){
  const r=hinkalLocalProofRecoverySchema.parse(input),name=prefix+r.fingerprint,text=JSON.stringify(r),prior=storage.getItem(name);
  if(prior!==null&&prior!==text)throw Error('A different saved witness already exists for this request');
  storage.setItem(name,text);if(storage.getItem(name)!==text)throw Error('Encrypted witness was not durably saved');
}
export function loadHinkalLocalProof(request:unknown,storage:Storage=localStorage){
  const text=storage.getItem(prefix+hinkalLocalProofFingerprint(request));
  if(!text)throw Error('Import the encrypted local-proof recovery file saved before signing');
  return hinkalLocalProofRecoverySchema.parse(JSON.parse(text));
}
