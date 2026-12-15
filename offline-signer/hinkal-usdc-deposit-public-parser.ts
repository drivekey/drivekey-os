import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {encodeHinkalUsdcDepositRequest} from './hinkal-usdc-deposit-codec';
async function main(){if(process.argv.length!==2)throw Error('Unsupported USDC deposit purpose');const frame=await readBoundedPipe(process.stdin,32768);
 try{process.stdout.write(encodeHinkalUsdcDepositRequest(parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(frame),32768)));}finally{frame.fill(0);}}
main().catch(()=>{process.stderr.write('USDC deposit request rejected.');process.exitCode=1;});
