// This must evaluate before snarkjs or any SDK dependency. The published
// browser build has a Math.random fallback when WebCrypto is absent.
import {webcrypto} from 'node:crypto';
import {isMainThread} from 'node:worker_threads';
if(!isMainThread||process.argv.length!==2||!(process.argv[1]==='/worker.cjs'||/[\\/]drivekey-hinkal-proof-worker\.cjs$/.test(process.argv[1]??'')))throw Error('Fixed standalone offline proof worker required.');
const random=webcrypto.getRandomValues;
export function assertOfflineProofRandomness(){
 if((globalThis.crypto as unknown)!==webcrypto||webcrypto.getRandomValues!==random||typeof random!=='function')throw Error('Genuine native offline proof WebCrypto required.');
 const probe=new Uint8Array(32);try{if(random.call(webcrypto,probe)!==probe)throw Error('Native proof entropy unavailable.');}finally{probe.fill(0);}
}
assertOfflineProofRandomness();
const noNetwork=async()=>{throw Error('Offline proof has no network transport.');};
Object.defineProperties(globalThis,{
 crypto:{value:webcrypto,writable:false,configurable:false},fetch:{value:noNetwork,writable:false,configurable:false},
 importScripts:{value:()=>{throw Error('No additional proof source.');},writable:false,configurable:false},
 Worker:{value:class{constructor(){throw Error('No nested proving workers.');}},writable:false,configurable:false},
});
