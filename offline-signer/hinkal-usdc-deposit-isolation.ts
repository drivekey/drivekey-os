import {runSandbox} from './sandbox-process';
import {encodeHinkalUsdcDepositSigningFrame,decodeHinkalUsdcDepositResponse,decodeHinkalUsdcDepositRequest,MAX_HINKAL_USDC_DEPOSIT_FRAME,MAX_HINKAL_USDC_DEPOSIT_REQUEST} from './hinkal-usdc-deposit-codec';
import {verifyHinkalUsdcDepositResponse} from '../core/hinkal-usdc-deposit-review';
export async function parseIsolatedHinkalUsdcDeposit(node:string,parser:string,input:Buffer){
 const output=await runSandbox({node,program:parser,args:[],inputLimit:32768,outputLimit:MAX_HINKAL_USDC_DEPOSIT_REQUEST,timeoutMs:20000,heapMb:128},input);
 try{return decodeHinkalUsdcDepositRequest(output);}finally{output.fill(0);}
}
export async function signIsolatedHinkalUsdcDeposit(node:string,worker:string,request:unknown,account:unknown,vault:unknown,fingerprint:string,password:string){
 const frame=encodeHinkalUsdcDepositSigningFrame(request,account,vault,fingerprint,password);
 try{const response=await runSandbox({node,program:worker,args:[],inputLimit:MAX_HINKAL_USDC_DEPOSIT_FRAME,outputLimit:24000,timeoutMs:90000,heapMb:256},frame);
  try{return verifyHinkalUsdcDepositResponse(decodeHinkalUsdcDepositResponse(response),request);}finally{response.fill(0);}
 }finally{frame.fill(0);}
}
