// SDK0.3.17 encryptUtxo/ecdh-sealed-keys format; no alternative wire format.
// This pure JS producer is usable in the restricted offline key process.
import nacl from 'tweetnacl';
import {blake2b} from '@noble/hashes/blake2b';
import {concat,getBytes,hexlify} from 'ethers';

export const HINKAL_PROTOCOL_ENCLAVE_ENCRYPTION_KEY='0x566de53cee38c8e4e87636e137b206b4799ae79b87d563f416008946bdf14427';
function recipientKey(value:string){
 if(!/^0x[0-9a-fA-F]{64}$/.test(value))throw Error('Exact Hinkal encryption public key required.');
 const bytes=getBytes(value);
 if(nacl.scalarMult(new Uint8Array(32).fill(7),bytes).every(x=>x===0))throw Error('Noncontributory Hinkal encryption key.');
 return bytes;
}
function sealedKey(contentKey:Uint8Array,recipient:Uint8Array){
 const ephemeral=nacl.box.keyPair(),combined=new Uint8Array(64);combined.set(ephemeral.publicKey);combined.set(recipient,32);
 const nonce=blake2b(combined,{dkLen:24});combined.fill(0);
 try{return concat([ephemeral.publicKey,nacl.box(contentKey,nonce,recipient,ephemeral.secretKey)]);}
 finally{ephemeral.secretKey.fill(0);nonce.fill(0);}
}
/** Count || nonce || recipient sealed key || protocol-enclave sealed key ||
 * secretbox. Both slots are retained under the published SDK trust model. */
export function sealHinkalProtocolMessage(plaintext:Uint8Array,encryptionPublicKey:string){
 if(!(plaintext instanceof Uint8Array)||plaintext.length<1||plaintext.length>512)throw Error('Bounded Hinkal protocol plaintext required.');
 const recipient=recipientKey(encryptionPublicKey),enclave=recipientKey(HINKAL_PROTOCOL_ENCLAVE_ENCRYPTION_KEY),key=nacl.randomBytes(32),nonce=nacl.randomBytes(24);
 try{return hexlify(concat([new Uint8Array([2]),nonce,sealedKey(key,recipient),sealedKey(key,enclave),nacl.secretbox(plaintext,nonce,key)]));}
 finally{key.fill(0);nonce.fill(0);}
}
