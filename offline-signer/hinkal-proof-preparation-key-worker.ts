import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {prepareOfflineHinkalProof} from './hinkal-proof-preparation-key-core';
import {signOfflineOwnedSelfHinkalTransaction} from './hinkal-owned-self-transaction-key-core';
async function run(){
 if(process.argv.length!==2)throw Error('Fixed offline proof preparation required.');
 const frame=await readBoundedPipe(process.stdin,131072);
 try{
  const command=parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(frame),131072),result=(command as {kind?:unknown})?.kind==='drivekey-offline-owned-self-hinkal-transaction-signing'
   ?await signOfflineOwnedSelfHinkalTransaction(command):await prepareOfflineHinkalProof(command),output=Buffer.from(JSON.stringify(result));
  try{if(output.length>262144)throw Error('Bounded offline proof witness required.');await new Promise<void>((resolve,reject)=>process.stdout.write(output,error=>error?reject(error):resolve()));}finally{output.fill(0);}
 }finally{frame.fill(0);}
}
run().catch(()=>{process.stderr.write('Offline Hinkal proof preparation rejected.');process.exitCode=1;});
