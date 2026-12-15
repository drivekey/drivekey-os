import {readBoundedPipe} from './bounded-pipe';
import {decodeHinkalUsdcDepositSigningFrame,encodeHinkalUsdcDepositResponse,MAX_HINKAL_USDC_DEPOSIT_FRAME} from './hinkal-usdc-deposit-codec';
import {signHinkalUsdcDepositStep} from './hinkal-usdc-deposit-key-core';
async function main(){if(process.argv.length!==2)throw Error('Unsupported deposit purpose');const frame=await readBoundedPipe(process.stdin,MAX_HINKAL_USDC_DEPOSIT_FRAME);
 try{const i=await decodeHinkalUsdcDepositSigningFrame(frame);process.stdout.write(encodeHinkalUsdcDepositResponse(await signHinkalUsdcDepositStep(i.request,i.account,i.vault,i.password,i.fingerprint)));}finally{frame.fill(0);}}
main().catch(()=>{process.stderr.write('Hinkal USDC deposit signing rejected.');process.exitCode=1;});
