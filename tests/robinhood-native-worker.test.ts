// Actual one-shot worker entry under --jitless. VM tests enforce OS confinement.
import {beforeAll,it,expect} from 'vitest';
import {build} from 'esbuild';
import {mkdtemp,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createOfflineVault} from '../offline-signer/vault';
import {robinhoodIsolationRequest} from './robinhood-isolation-fixture';
import {encodeRobinhoodSigningFrame,decodeRobinhoodResponseFrame} from '../offline-signer/robinhood-boundary-codec';
import {verifyResponse} from '../core/protocol';
let worker:string,vault:Awaited<ReturnType<typeof createOfflineVault>>;
const password='\ufeffDisposable native Robinhood regression 🔒';
beforeAll(async()=>{
 const base=resolve('outputs/test-fixtures');await mkdir(base,{recursive:true});
 const out=await mkdtemp(join(base,'robinhood-native-worker-'));worker=join(out,'worker.cjs');
 await build({entryPoints:['offline-signer/robinhood-key-worker.ts'],outfile:worker,bundle:true,platform:'node',target:'node22'});
 vault=await createOfflineVault(password);
},30000);
function run(secret:string){const request=robinhoodIsolationRequest(vault),frame=encodeRobinhoodSigningFrame(request,vault,request.fingerprint,secret);try{return {request,child:spawnSync(process.execPath,['--jitless','--no-addons','--max-old-space-size=128',worker],{input:frame,timeout:10000,maxBuffer:32768,windowsHide:true})};}finally{frame.fill(0);}}
it('signs an existing Ethers-encrypted v2 vault within the bounded worker runtime',()=>{
 const {request,child}=run(password);expect(child.error).toBeUndefined();expect(child.status).toBe(0);
 const response=decodeRobinhoodResponseFrame(child.stdout);expect(verifyResponse(response,request,vault.public).signer).toBe(vault.public.address);
});
it('rejects a wrong passphrase without any signed output',()=>{const {child}=run('Wrong disposable passphrase');expect(child.error).toBeUndefined();expect(child.status).toBe(1);expect(child.stdout.length).toBe(0);});
