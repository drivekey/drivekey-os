// Pure RN group/Poseidon + TweetNaCl; no sodium/WASM/native-addon fallback.
import nacl from 'tweetnacl';
import {getBytes,hexlify,keccak256,toBeHex,getAddress,verifyMessage} from 'ethers';
import {getHinkalCrypto} from './hinkal-crypto-runtime';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {HINKAL_FIELD as P} from './hinkal-evm-commitments';
import type {ControlledRecipientPolicy} from './hinkal-controlled-recipient-protocol';
export function controlledRecipientEncryptionPublicKey(view:bigint){
 const seed=getBytes(keccak256(toBeHex(view))),digest=nacl.hash(seed);seed.fill(0);const secret=digest.slice(0,32);digest.fill(0);
 const pair=(()=>{try{return nacl.box.keyPair.fromSecretKey(secret);}finally{secret.fill(0);}})();
 try{return hexlify(pair.publicKey);}finally{pair.secretKey.fill(0);}
}
export async function controlledRecipientDetailsForH0(view:bigint,pub:[string,string],H0:[string,string]){
 const {jub,hash}=await getHinkalCrypto(),point=H0.map(BigInt) as [bigint,bigint],key=pub.map(BigInt) as [bigint,bigint];
 if(view<=0n||view>=2n**250n||!jub.inSubgroup(point)||!jub.inSubgroup(key)||(point[0]===0n&&point[1]===1n)||(key[0]===0n&&key[1]===1n))throw Error('Invalid controlled recipient key or point');
 const H1=jub.mulPointEscalar(point,view),sign=(n:bigint)=>n>P/2n?1n:0n,stealth=hash(2n*sign(point[0])+sign(H1[0]),point[1],H1[1],key[0],key[1],view);
 return parseHinkalPrivateRecipient([toBeHex(stealth),...point.map(String),...H1.map(String),controlledRecipientEncryptionPublicKey(view)].join(','));
}
export async function createControlledRecipientDetails(view:bigint,pub:[string,string]){
 const {jub}=await getHinkalCrypto();let scalar=BigInt(hexlify(crypto.getRandomValues(new Uint8Array(31)))),ready=false;
 for(let i=0;i<4096;i++){if(scalar>0n&&scalar<2n**250n&&scalar*view%P<2n**250n){ready=true;break;}scalar=scalar*10n%P;}
 if(!ready)throw Error('Bounded receiving randomization failed');
 const H0=jub.mulPointEscalar(jub.Base8,scalar).map(String) as [string,string];return controlledRecipientDetailsForH0(view,pub,H0);
}
function canonical(v:any):string{return Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);}
export async function compareControlledRecipientLegacy(view:bigint,pub:[string,string],policy:ControlledRecipientPolicy){
 if(!policy.legacy)return {comparison:'no-legacy-binding' as const,details:await createControlledRecipientDetails(view,pub)};
 const b=policy.legacy,message='DriveKey Hinkal recipient binding v1\n'+canonical({chain:'ethereum',address:getAddress(b.recipient),recipientInfo:b.recipientInfo});
 if(getAddress(b.recipient)!==getAddress(policy.ethereum)||getAddress(verifyMessage(message,b.recipientBindingSignature))!==getAddress(policy.ethereum))throw Error('Code-pinned legacy wallet binding differs');
 const legacy=await parseHinkalPrivateRecipient(b.recipientInfo),derived=await controlledRecipientDetailsForH0(view,pub,legacy.H0);
 const same=legacy.stealthAddress===derived.stealthAddress&&JSON.stringify(legacy.H1)===JSON.stringify(derived.H1)&&legacy.encryptionPublicKey.toLowerCase()===derived.encryptionPublicKey.toLowerCase();
 return same?{comparison:'matches-current-session' as const,details:legacy}:{comparison:'not-matching-current-session-fresh-details' as const,details:await createControlledRecipientDetails(view,pub)};
}

