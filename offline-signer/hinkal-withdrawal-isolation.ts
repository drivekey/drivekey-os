import {runSandbox} from './sandbox-process';
import {decodeHinkalWithdrawalRequest,encodeHinkalWithdrawalSigningFrame,decodeHinkalWithdrawalResponse} from './hinkal-withdrawal-codec';
import {MAX_HINKAL_REQUEST_FRAME,MAX_HINKAL_SIGN_FRAME,MAX_HINKAL_RESPONSE_FRAME} from './hinkal-swap-codec';
import {hinkalWithdrawalFingerprint} from '../core/hinkal-withdrawal-protocol';
import {verifyHinkalReturnedSignature} from '../core/hinkal-returned-signature';
export async function parseIsolatedHinkalWithdrawal(node:string,parser:string,input:Buffer){const out=await runSandbox({node,program:parser,args:[],inputLimit:32768,outputLimit:MAX_HINKAL_REQUEST_FRAME,timeoutMs:20000,heapMb:128},input);try{return decodeHinkalWithdrawalRequest(out);}finally{out.fill(0);}}
export async function signIsolatedHinkalWithdrawal(node:string,worker:string,request:Parameters<typeof verifyHinkalReturnedSignature>[1],vault:unknown,fingerprint:string,password:string,trust:{enrolledSpendingPublicKey:readonly[string,string];acceptedProviderSigner:string}){
 const frame=encodeHinkalWithdrawalSigningFrame(request,vault,fingerprint,password);try{const out=await runSandbox({node,program:worker,args:[],inputLimit:MAX_HINKAL_SIGN_FRAME,outputLimit:MAX_HINKAL_RESPONSE_FRAME,timeoutMs:90000,heapMb:256},frame);
  try{const response=decodeHinkalWithdrawalResponse(out);await verifyHinkalReturnedSignature(response,request,hinkalWithdrawalFingerprint(request),trust.enrolledSpendingPublicKey,trust.acceptedProviderSigner);return response;}finally{out.fill(0);}
 }finally{frame.fill(0);}
}
