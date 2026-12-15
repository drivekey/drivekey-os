import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {encodeHinkalEthDepositRequest} from './hinkal-eth-deposit-codec';
async function main(){if(process.argv.length!==2)throw Error('Unsupported ETH deposit purpose');const input=await readBoundedPipe(process.stdin,32768);try{process.stdout.write(encodeHinkalEthDepositRequest(parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(input),32768)));}finally{input.fill(0);}}
main().catch(()=>{process.stderr.write('ETH deposit request rejected.');process.exitCode=1;});
