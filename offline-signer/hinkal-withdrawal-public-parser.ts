import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {encodeHinkalWithdrawalRequest} from './hinkal-withdrawal-codec';
import {parseHinkalWithdrawalRequestV2} from '../core/hinkal-withdrawal-protocol';
async function main(){if(process.argv.length!==2)throw Error('Unsupported withdrawal purpose');const frame=await readBoundedPipe(process.stdin,32768);
 try{process.stdout.write(encodeHinkalWithdrawalRequest(parseHinkalWithdrawalRequestV2(parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(frame),32768))));}finally{frame.fill(0);}}
main().catch(()=>{process.stderr.write('Hinkal withdrawal request rejected.');process.exitCode=1;});
