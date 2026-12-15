// Synthetic typed/key tests; OS enforcement is established separately in Linux.
import {beforeAll,beforeEach,afterEach,it,expect,vi} from 'vitest';
import {Wallet,Transaction,decryptKeystoreJson,verifyMessage} from 'ethers';
import {createOfflineVault} from '../offline-signer/vault';
import {fingerprint,approvalMessage,verifyResponse,TTL_MS} from '../core/protocol';
import {robinhoodIsolationRequest} from './robinhood-isolation-fixture';
import {encodeRobinhoodRequestFrame,decodeRobinhoodRequestFrame,encodeRobinhoodVaultFrame,decodeRobinhoodVaultFrame,encodeRobinhoodSigningFrame,decodeRobinhoodSigningFrame,decodeRobinhoodResponseFrame,MAX_ROBINHOOD_SIGN_FRAME} from '../offline-signer/robinhood-boundary-codec';
import {signRobinhoodFrame} from '../offline-signer/robinhood-key-core';
const control=vi.hoisted(()=>({clock:0,afterUnlock:null as number|null,afterSign:null as number|null,wrongKey:false,wrongSignature:false,calls:0}));
vi.mock('ethers',async original=>{
 const actual=await original<typeof import('ethers')>();
 return {...actual,decryptKeystoreJson:vi.fn(async(...args:Parameters<typeof actual.decryptKeystoreJson>)=>{
  const account=await actual.decryptKeystoreJson(...args);if(control.wrongKey)account.privateKey=actual.Wallet.createRandom().privateKey;if(control.afterUnlock!==null)control.clock=control.afterUnlock;return account;
 })};
});
const password='\ufeffSynthetic Robinhood fixture only 🔒';let vault:Awaited<ReturnType<typeof createOfflineVault>>,other:typeof vault,now:number;
beforeAll(async()=>{vault=await createOfflineVault(password);other=await createOfflineVault(password);},30000);
beforeEach(()=>{now=Date.now();control.clock=now;control.afterUnlock=control.afterSign=null;control.wrongKey=control.wrongSignature=false;control.calls=0;vi.mocked(decryptKeystoreJson).mockClear();vi.spyOn(Date,'now').mockImplementation(()=>control.clock);
 const original=Wallet.prototype.signTransaction;vi.spyOn(Wallet.prototype,'signTransaction').mockImplementation(async function(this:Wallet,tx){control.calls++;const signed=await original.call(control.wrongSignature?Wallet.createRandom():this,tx);if(control.afterSign!==null)control.clock=control.afterSign;return signed;});
});
afterEach(()=>vi.restoreAllMocks());
async function rejectsBeforeUnlock(frame:Buffer){await expect(signRobinhoodFrame(frame)).rejects.toThrow();expect(decryptKeystoreJson).not.toHaveBeenCalled();expect(control.calls).toBe(0);expect(frame.every(b=>b===0)).toBe(true);}
it('roundtrips exact UUID/address/date and keystore spelling, preserving BOM passphrase',()=>{
 const r=robinhoodIsolationRequest(vault,now);r.deviceId=r.deviceId.toUpperCase();r.from=r.from.toLowerCase();r.fingerprint=fingerprint(r);
 expect(decodeRobinhoodRequestFrame(encodeRobinhoodRequestFrame(r))).toEqual(r);expect(decodeRobinhoodVaultFrame(encodeRobinhoodVaultFrame(vault))).toEqual(vault);
 expect(decodeRobinhoodSigningFrame(encodeRobinhoodSigningFrame(r,vault,r.fingerprint,password)).password).toBe(password);
});
it('signs exact native transfer and request approval, self-verifies and clears input frame',async()=>{
 const r=robinhoodIsolationRequest(vault,now),frame=encodeRobinhoodSigningFrame(r,vault,r.fingerprint,password),response=decodeRobinhoodResponseFrame(await signRobinhoodFrame(frame));
 expect(verifyResponse(response,r,vault.public,now).version).toBe(2);expect(Transaction.from(response.rawSignedTransaction).unsignedSerialized).toBe(r.unsignedTransaction);expect(verifyMessage(approvalMessage(r),response.approvalSignature)).toBe(vault.public.address);expect(frame.every(b=>b===0)).toBe(true);expect(control.calls).toBe(1);
});
it.each(['magic','truncated','trailing','oversize','json'])('rejects %s signing frame before unlock',async kind=>{
 const r=robinhoodIsolationRequest(vault,now),valid=encodeRobinhoodSigningFrame(r,vault,r.fingerprint,password);
 const frame=kind==='magic'?Buffer.from(valid):kind==='truncated'?Buffer.from(valid.subarray(0,-1)):kind==='trailing'?Buffer.concat([valid,Buffer.from([0])]):kind==='json'?Buffer.from(JSON.stringify(r)):Buffer.alloc(MAX_ROBINHOOD_SIGN_FRAME+1);if(kind==='magic')frame[0]^=1;await rejectsBeforeUnlock(frame);valid.fill(0);
});
it('rejects malformed UTF8 and lossy/surrogate/oversized passwords',()=>{
 const r=robinhoodIsolationRequest(vault,now),frame=encodeRobinhoodSigningFrame(r,vault,r.fingerprint,password);frame[frame.length-1]=255;expect(()=>decodeRobinhoodSigningFrame(frame)).toThrow();frame.fill(0);
 for(const p of ['x\ud800','x'.repeat(257)])expect(()=>encodeRobinhoodSigningFrame(r,vault,r.fingerprint,p)).toThrow();
});
it.each(['recipient','value','nonce','fee','device','deadline'])('rejects valid substituted %s against original approval',async kind=>{
 const r=robinhoodIsolationRequest(vault,now),prior=r.fingerprint,tx=Transaction.from(r.unsignedTransaction);
 if(kind==='recipient'){tx.to=other.public.address;r.to=other.public.address;}if(kind==='value'){tx.value=2n;r.value='2';}if(kind==='nonce'){tx.nonce=1;r.nonce='1';}if(kind==='fee'){tx.maxFeePerGas=2000000000n;r.maxFeePerGas='2000000000';}if(kind==='device')r.deviceId=other.public.deviceId;
 if(kind==='deadline'){r.createdAt=new Date(now+1000).toISOString();r.expiresAt=new Date(now+TTL_MS+1000).toISOString();}r.unsignedTransaction=tx.unsignedSerialized;r.fingerprint=fingerprint(r);await rejectsBeforeUnlock(encodeRobinhoodSigningFrame(r,vault,prior,password));
});
it.each(['chain','call','access-list','signed','display'])('rejects forbidden or inconsistent %s transaction before unlock',async kind=>{
 const r=robinhoodIsolationRequest(vault,now),tx=Transaction.from(r.unsignedTransaction);
 if(kind==='chain')tx.chainId=1n;if(kind==='call')tx.data='0x1234';if(kind==='access-list')tx.accessList=[{address:r.to,storageKeys:[]}];if(kind==='display')r.value='2';
 r.unsignedTransaction=kind==='signed'?await Wallet.createRandom().signTransaction(tx):tx.unsignedSerialized;r.fingerprint=fingerprint(r);control.calls=0;await rejectsBeforeUnlock(encodeRobinhoodSigningFrame(r,vault,r.fingerprint,password));
});
it('rejects wrong vault and preexisting expiry before decrypt',async()=>{
 const r=robinhoodIsolationRequest(vault,now);await rejectsBeforeUnlock(encodeRobinhoodSigningFrame(r,other,r.fingerprint,password));const expired=robinhoodIsolationRequest(vault,now-TTL_MS);await rejectsBeforeUnlock(encodeRobinhoodSigningFrame(expired,vault,expired.fingerprint,password));
});
it.each(['unlock','sign'])('rejects expiry reached during %s',async phase=>{
 const r=robinhoodIsolationRequest(vault,now);if(phase==='unlock')control.afterUnlock=Date.parse(r.expiresAt);else control.afterSign=Date.parse(r.expiresAt);
 const frame=encodeRobinhoodSigningFrame(r,vault,r.fingerprint,password);await expect(signRobinhoodFrame(frame)).rejects.toThrow('expired');expect(frame.every(b=>b===0)).toBe(true);expect(control.calls).toBe(phase==='unlock'?0:1);
});
it.each(['key','signature'])('rejects different actual %s',async kind=>{const r=robinhoodIsolationRequest(vault,now);control.wrongKey=kind==='key';control.wrongSignature=kind==='signature';await expect(signRobinhoodFrame(encodeRobinhoodSigningFrame(r,vault,r.fingerprint,password))).rejects.toThrow();});
it('rejects wrong password and changed ciphertext without signing',async()=>{
 const r=robinhoodIsolationRequest(vault,now);await expect(signRobinhoodFrame(encodeRobinhoodSigningFrame(r,vault,r.fingerprint,'wrong synthetic password'))).rejects.toThrow();
 const bad=structuredClone(vault);bad.keystore.Crypto.ciphertext=(bad.keystore.Crypto.ciphertext.startsWith('00')?'01':'00')+bad.keystore.Crypto.ciphertext.slice(2);await expect(signRobinhoodFrame(encodeRobinhoodSigningFrame(r,bad,r.fingerprint,password))).rejects.toThrow();expect(control.calls).toBe(0);
});
it('rejects alternate KDF/schema constants rather than normalizing encrypted envelopes',()=>{
 for(const patch of [{n:2},{r:1},{p:2},{dklen:64}]){const bad=structuredClone(vault);Object.assign(bad.keystore.Crypto.kdfparams,patch);expect(()=>encodeRobinhoodVaultFrame(bad)).toThrow();}
});
