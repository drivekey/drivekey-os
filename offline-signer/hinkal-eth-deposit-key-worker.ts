import {readBoundedPipe} from './bounded-pipe';
import {decodeHinkalEthDepositSigningFrame,encodeHinkalEthDepositResponse,MAX_HINKAL_ETH_DEPOSIT_FRAME} from './hinkal-eth-deposit-codec';
import {signHinkalEthDepositStep} from './hinkal-eth-deposit-key-core';
async function main(){if(process.argv.length!==2)throw Error('Unsupported ETH deposit purpose');const input=await readBoundedPipe(process.stdin,MAX_HINKAL_ETH_DEPOSIT_FRAME);try{const i=decodeHinkalEthDepositSigningFrame(input);process.stdout.write(encodeHinkalEthDepositResponse(await signHinkalEthDepositStep(i.request,i.account,i.vault,i.password,i.fingerprint)));}finally{input.fill(0);}}
main().catch(()=>{process.stderr.write('ETH deposit signing rejected.');process.exitCode=1;});
