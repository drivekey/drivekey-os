import nacl from 'tweetnacl';
import {getBytes,hexlify,keccak256,toBeHex,ZeroAddress} from 'ethers';
import {deriveHinkalOwnedNote} from './hinkal-note-crypto';
import {verifyHinkalDepositCiphertext} from './hinkal-deposit-ciphertext';
/** Authenticate the protocol's own-wallet on-chain output metadata using the
 * existing pure sealed-box verifier. No recipient string is taken on trust. */
export async function verifyHinkalOwnedOutputCiphertext(input:{encrypted:string;H0:[string,string];H1:[string,string];nullifyingKey:bigint;spendingPublicKey:[string,string]}){
 const own=await deriveHinkalOwnedNote({token:ZeroAddress,amount:'1',timestamp:'0',H0:input.H0},input.nullifyingKey,input.spendingPublicKey),seed=getBytes(keccak256(toBeHex(input.nullifyingKey))),digest=nacl.hash(seed);seed.fill(0);const secret=digest.slice(0,32);digest.fill(0);const pair=nacl.box.keyPair.fromSecretKey(secret);secret.fill(0);
 let encryptionPublicKey:string;try{encryptionPublicKey=hexlify(pair.publicKey);}finally{pair.secretKey.fill(0);}
 return verifyHinkalDepositCiphertext({encrypted:input.encrypted,recipientInfo:[toBeHex(BigInt(own.stealthAddress)),...input.H0,...input.H1,encryptionPublicKey].join(','),nullifyingKey:input.nullifyingKey,spendingPublicKey:input.spendingPublicKey});
}
