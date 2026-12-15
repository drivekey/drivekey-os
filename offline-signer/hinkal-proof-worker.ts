import {readBoundedPipe} from './bounded-pipe';
import {hinkalSelfProofFailureExitCode} from './hinkal-proof-failure';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {proveOfflineHinkal,OFFLINE_HINKAL_PROOF_INPUT_LIMIT,OFFLINE_HINKAL_PROOF_OUTPUT_LIMIT} from './hinkal-proof-prover';
async function run(){
 if(process.argv.length!==2)throw Error('Fixed offline proof purpose required.');
 const frame=await readBoundedPipe(process.stdin,OFFLINE_HINKAL_PROOF_INPUT_LIMIT);
 try{const input=parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(frame),OFFLINE_HINKAL_PROOF_INPUT_LIMIT),result=await proveOfflineHinkal(input),output=Buffer.from(JSON.stringify(result));
  try{if(output.length>OFFLINE_HINKAL_PROOF_OUTPUT_LIMIT)throw Error('Offline proof output bound.');await new Promise<void>((resolve,reject)=>process.stdout.write(output,error=>error?reject(error):resolve()));}finally{output.fill(0);}
 }finally{frame.fill(0);}
}
run().catch(error=>{process.stderr.write('Offline private proof rejected.');process.exitCode=hinkalSelfProofFailureExitCode(error);});
