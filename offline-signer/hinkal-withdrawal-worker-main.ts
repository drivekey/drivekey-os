import {readBoundedPipe} from './bounded-pipe';
import {MAX_HINKAL_SIGN_FRAME} from './hinkal-swap-codec';
import {decodeHinkalWithdrawalSigningFrame,encodeHinkalWithdrawalResponse} from './hinkal-withdrawal-codec';
import type {signHinkalWithdrawal} from './hinkal-withdrawal-key-core';
export async function runHinkalWithdrawalWorker(sign:typeof signHinkalWithdrawal){
 if(process.argv.length!==2)throw Error('Unsupported withdrawal purpose');const frame=await readBoundedPipe(process.stdin,MAX_HINKAL_SIGN_FRAME);
 try{const i=decodeHinkalWithdrawalSigningFrame(frame);process.stdout.write(encodeHinkalWithdrawalResponse(await sign(i.request,i.vault,i.password,i.fingerprint)));}finally{frame.fill(0);}
}
