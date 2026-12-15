// Full GUI/broker order using synthetic IPC/media shims, not kernel evidence.
import {beforeAll,beforeEach,afterEach,it,expect,vi} from 'vitest';
import {createOfflineVault} from '../offline-signer/vault';
import {guiAction} from '../offline-signer/gui-service';
import {robinhoodOfflineAction} from '../offline-signer/robinhood-service';
import {verifyResponse,validateRequest,TTL_MS,type TransferRequest} from '../core/protocol';
import {robinhoodIsolationRequest} from './robinhood-isolation-fixture';
import {runSandbox,type SandboxProgram} from '../offline-signer/sandbox-process';
import {readJsonFile} from '../core/files';
const state=vi.hoisted(()=>({files:new Map<string,Buffer>(),events:[] as string[],running:false,fail:'',afterParser:null as null|(()=>void),afterKey:null as null|(()=>void),reply:null as null|Buffer}));
vi.mock('../offline-signer/environment',()=>({assertOfflineEnvironment:vi.fn(async()=>{})}));
vi.mock('../core/files',async original=>({...await original<typeof import('../core/files')>(),safeDirectory:vi.fn(async(d:string)=>d),readJsonFile:vi.fn(async()=>{throw Error('Unexpected legacy JSON read.');})}));
vi.mock('../offline-signer/exchange-bytes',()=>({
 readBoundedExchangeBytes:vi.fn(async(_dir:string,name:string)=>{if(state.running)throw Error('Media read while key alive.');state.events.push('read:'+name);const b=state.files.get(name);if(!b)throw Object.assign(Error('Missing file.'),{code:'ENOENT'});if(!b.length||b.length>32768)throw Error('Oversized file.');return Buffer.from(b);}),
 writeBoundedExchangeBytes:vi.fn(async(_dir:string,name:string,b:Buffer)=>{if(state.running)throw Error('Media write while key alive.');state.events.push('write');if(state.fail==='write')throw Error('Interrupted publication.');state.files.set(name,Buffer.from(b));}),
}));
vi.mock('../offline-signer/sandbox-process',()=>({runSandbox:vi.fn(async(p:SandboxProgram,b:Buffer)=>{
 if(b.length>p.inputLimit)throw Error('Input exceeds limit.');let result:Buffer;
 if(p.args.length){const purpose=p.args[0];state.events.push('parser:'+purpose);if(state.fail===purpose)throw Error('Synthetic parser failure.');
  const {parseStrictPublicJson}=await import('../core/strict-public-json');const value=parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b),32768);
  const {encodeRobinhoodRequestFrame,encodeRobinhoodVaultFrame}=await import('../offline-signer/robinhood-boundary-codec');
  result=purpose==='robinhood-request'?encodeRobinhoodRequestFrame(validateRequest(value,Date.now(),false)):encodeRobinhoodVaultFrame(value);if(purpose==='robinhood-vault')state.afterParser?.();
 }else{state.events.push('key-start');state.running=true;try{if(state.fail==='key')throw Error('Synthetic process failure.');const {signRobinhoodFrame}=await import('../offline-signer/robinhood-key-core');result=state.reply??await signRobinhoodFrame(b);}finally{state.running=false;state.events.push('key-exit');}state.afterKey?.();}
 if(result.length>p.outputLimit)throw Error('Output exceeds limit.');return result;
})}));
const password='Synthetic Robinhood broker fixture only',output='signed-response.json',sentinel=Buffer.from('prior synthetic output');
let vault:Awaited<ReturnType<typeof createOfflineVault>>,r:TransferRequest;
const put=(name:string,value:unknown)=>state.files.set(name,Buffer.from(JSON.stringify(value)));
beforeAll(async()=>{vault=await createOfflineVault(password);},20000);
beforeEach(()=>{state.files.clear();state.events=[];state.running=false;state.fail='';state.afterParser=state.afterKey=null;state.reply=null;vi.mocked(runSandbox).mockClear();vi.mocked(readJsonFile).mockClear();r=robinhoodIsolationRequest(vault);put('unsigned-request.json',r);put('vault-encrypted.json',vault);state.files.set(output,Buffer.from(sentinel));});
afterEach(()=>vi.restoreAllMocks());
const sign=()=>guiAction({action:'sign',password,fingerprint:r.fingerprint,consent:true},'/synthetic');
it('keeps default GUI review/sign without legacy parsing and publishes only after worker exit',async()=>{
 expect(await guiAction({action:'review'},'/synthetic')).toMatchObject({review:{recipient:r.to,nonce:r.nonce,fingerprint:r.fingerprint,deadlineUTC:r.expiresAt}});
 expect(await robinhoodOfflineAction({action:'inspect'},'/synthetic')).toMatchObject({inspection:{state:'ready',canSign:true}});
 const result=await sign();expect(result).toHaveProperty('hash');expect(verifyResponse(JSON.parse(state.files.get(output)!.toString()),r,vault.public).version).toBe(2);expect(readJsonFile).not.toHaveBeenCalled();expect(state.events.indexOf('key-exit')).toBeLessThan(state.events.indexOf('write'));
});
it('requires exact current fingerprint and consent before key launch',async()=>{
 await expect(guiAction({action:'sign',password,fingerprint:r.fingerprint},'/synthetic')).rejects.toThrow();await expect(guiAction({action:'sign',password,fingerprint:'0x'+'00'.repeat(32),consent:true},'/synthetic')).rejects.toThrow('changed');expect(state.events).not.toContain('key-start');expect(state.files.get(output)).toEqual(sentinel);
});
it.each(['robinhood-request','robinhood-vault','key','write'])('fails closed on %s failure without overwriting prior response',async kind=>{state.fail=kind;await expect(sign()).rejects.toThrow();expect(state.files.get(output)).toEqual(sentinel);expect(readJsonFile).not.toHaveBeenCalled();});
it.each(['unsigned-request.json','vault-encrypted.json'])('detects raw %s replacement before or after signing',async name=>{
 const original=Buffer.from(state.files.get(name)!);const mutate=()=>state.files.set(name,Buffer.concat([original,Buffer.from(' ')]));state.afterParser=mutate;await expect(sign()).rejects.toThrow('changed');expect(state.events).not.toContain('key-start');
 state.files.set(name,original);state.afterParser=null;state.afterKey=mutate;await expect(sign()).rejects.toThrow('changed');expect(state.files.get(output)).toEqual(sentinel);
});
it('refuses expiry reached after key exit before publication',async()=>{state.afterKey=()=>vi.spyOn(Date,'now').mockReturnValue(Date.parse(r.expiresAt));await expect(sign()).rejects.toThrow('expired');expect(state.files.get(output)).toEqual(sentinel);});
it('refuses malformed key reply and independent mismatched reply verification',async()=>{
 state.reply=Buffer.from('bad');await expect(sign()).rejects.toThrow();state.reply=null;await sign();const s=JSON.parse(state.files.get(output)!.toString());const {encodeRobinhoodResponseFrame}=await import('../offline-signer/robinhood-boundary-codec');state.reply=encodeRobinhoodResponseFrame({...s,fingerprint:'0x'+'00'.repeat(32)});state.files.set(output,Buffer.from(sentinel));await expect(sign()).rejects.toThrow('different');expect(state.files.get(output)).toEqual(sentinel);
});
it.each(['duplicate','escaped-duplicate','utf8','bom','trailing','oversize'])('rejects %s media without legacy fallback',async kind=>{
 const b=state.files.get('unsigned-request.json')!;state.files.set('unsigned-request.json',kind==='duplicate'?Buffer.from(b.toString().replace('{','{"version":2,')):kind==='escaped-duplicate'?Buffer.from(b.toString().replace('{','{"\\u0076ersion":2,')):kind==='utf8'?Buffer.from([255]):kind==='bom'?Buffer.concat([Buffer.from([239,187,191]),b]):kind==='oversize'?Buffer.alloc(32769):Buffer.concat([b,Buffer.from('{}')]));await expect(sign()).rejects.toThrow();expect(state.events).not.toContain('key-start');expect(readJsonFile).not.toHaveBeenCalled();
});
it('preserves missing, malformed, unmatched and expired read-only inspection',async()=>{
 state.files.delete('unsigned-request.json');expect(await robinhoodOfflineAction({action:'inspect'},'/synthetic')).toMatchObject({inspection:{state:'missing',canSign:false}});
 state.files.set('unsigned-request.json',Buffer.from('bad'));expect(await robinhoodOfflineAction({action:'inspect'},'/synthetic')).toMatchObject({inspection:{state:'invalid',canSign:false}});
 put('unsigned-request.json',r);state.files.delete('vault-encrypted.json');expect(await robinhoodOfflineAction({action:'inspect'},'/synthetic')).toMatchObject({inspection:{state:'unbound',canSign:false}});put('vault-encrypted.json',vault);
 r=robinhoodIsolationRequest(vault,Date.now()-TTL_MS);put('unsigned-request.json',r);expect(await robinhoodOfflineAction({action:'inspect'},'/synthetic')).toMatchObject({inspection:{state:'expired',canSign:false}});await expect(sign()).rejects.toThrow('expired');expect(state.events).not.toContain('key-start');
});
