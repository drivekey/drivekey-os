import nacl from 'tweetnacl';
import {blake2b} from '@noble/hashes/blake2b';
import {getBytes,hexlify,keccak256,toBeHex} from 'ethers';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {deriveHinkalOwnedNote,deriveHinkalStealthH1} from './hinkal-note-crypto';

/** Pure-JavaScript opening of the existing libsodium sealed-box framing.
 * Source: libsodium crypto_box_seal.c and curve25519xsalsa20poly1305 seed_keypair.
 * BLAKE2b uses a 24-byte output parameter, not a truncated 64-byte digest.
 * No WebAssembly, provider, spending key, or alternate encryption format. */
export async function verifyHinkalDepositCiphertext(input:{encrypted:string;recipientInfo:string;nullifyingKey:bigint;spendingPublicKey:[string,string]}){
 const recipient=await parseHinkalPrivateRecipient(input.recipientInfo),H1=await deriveHinkalStealthH1(recipient.H0,input.nullifyingKey),
  own=await deriveHinkalOwnedNote({amount:'1',token:'0x'+'00'.repeat(20),timestamp:'0',H0:recipient.H0},input.nullifyingKey,input.spendingPublicKey);
 if(JSON.stringify(H1)!==JSON.stringify(recipient.H1)||own.stealthAddress!==recipient.stealthAddress)throw Error('Deposit receiving details are not owned by this wallet');
 if(typeof input.encrypted!=='string'||!/^0x(?:[0-9a-fA-F]{2})+$/.test(input.encrypted)||input.encrypted.length>1026)throw Error('Unsupported deposit encryption framing');
 const packet=getBytes(input.encrypted);if(packet[0]!==2||packet.length<201||packet.length>512)throw Error('Unsupported deposit encryption framing');
 const seed=getBytes(keccak256(toBeHex(input.nullifyingKey))),digest=nacl.hash(seed);seed.fill(0);const rawSecret=digest.slice(0,32);digest.fill(0);
 const keys=nacl.box.keyPair.fromSecretKey(rawSecret);rawSecret.fill(0);let contentKey:Uint8Array|null= null,plain:Uint8Array|null=null;
 try{
  if(hexlify(keys.publicKey)!==recipient.encryptionPublicKey.toLowerCase())throw Error('Deposit encryption key belongs to another wallet');
  const ephemeral=packet.subarray(25,57),combined=new Uint8Array(64);combined.set(ephemeral);combined.set(keys.publicKey,32);
  const nonce=blake2b(combined,{dkLen:24});combined.fill(0);
  if(nacl.scalarMult(keys.secretKey,ephemeral).every(x=>x===0))throw Error('Noncontributory deposit encryption key');
  contentKey=nacl.box.open(packet.subarray(57,105),nonce,ephemeral,keys.secretKey);nonce.fill(0);
  if(!contentKey||contentKey.length!==32)throw Error('Deposit content key authentication failed');
  plain=nacl.secretbox.open(packet.subarray(185),packet.subarray(1,25),contentKey);if(!plain)throw Error('Deposit ciphertext authentication failed');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(plain),fields=text.split('0x');
  if(fields.length!==3||fields[0]!==''||! /^[0-9a-fA-F]{64}$/.test(fields[1])||! /^(?:[0-9a-fA-F]{2}){1,32}$/.test(fields[2])||
   '0x'+fields[1].toLowerCase()!==hexlify(keys.publicKey)||BigInt('0x'+fields[2]).toString()!==own.stealthAddress)throw Error('Deposit authenticated metadata differs from the receiving wallet');
  return{recipientDecryptabilityVerified:true as const,noteOwnershipVerified:true as const,ciphertextAuthenticated:true as const,chainMembershipVerified:false as const,spendingAuthorized:false as const};
 }finally{keys.secretKey.fill(0);contentKey?.fill(0);plain?.fill(0);}
}
