import {runSandbox} from './sandbox-process';
import {usbRecipientFingerprint,validateUsbRecipientRequest,verifyUsbRecipientExport,verifyUsbRecipientBinding,type UsbRecipientProvenance} from '../core/hinkal-usb-recipient';
import {decodeUsbRecipientRequest,decodeUsbRecipientResponse,encodeUsbRecipientCommand,RECIPIENT_COMMAND_LIMIT,RECIPIENT_REQUEST_LIMIT,RECIPIENT_RESPONSE_LIMIT} from './hinkal-recipient-codec';
export async function parseUsbRecipientRequest(node:string,parser:string,input:Buffer){
  const output=await runSandbox({node,program:parser,args:[],inputLimit:8192,outputLimit:RECIPIENT_REQUEST_LIMIT,timeoutMs:20000,heapMb:128},input);
  try{return validateUsbRecipientRequest(decodeUsbRecipientRequest(output));}finally{output.fill(0);}
}
export async function parseUsbRecipientBinding(node:string,parser:string,input:Buffer){
  const output=await runSandbox({node,program:parser,args:[],inputLimit:8192,outputLimit:RECIPIENT_RESPONSE_LIMIT,timeoutMs:20000,heapMb:128},input);
  try{return await verifyUsbRecipientBinding(decodeUsbRecipientResponse(output));}finally{output.fill(0);}
}
export async function exportIsolatedUsbRecipient(node:string,worker:string,requestInput:unknown,account:unknown,vault:{public:unknown},password:string,fingerprint:string,provenance:UsbRecipientProvenance){
  const request=validateUsbRecipientRequest(requestInput);
  if(fingerprint!==usbRecipientFingerprint(request))throw Error('USB receiving approval changed.');
  const input=encodeUsbRecipientCommand(request,account,vault,fingerprint,password);
  try{const output=await runSandbox({node,program:worker,args:[],inputLimit:RECIPIENT_COMMAND_LIMIT,outputLimit:RECIPIENT_RESPONSE_LIMIT,timeoutMs:90000,heapMb:256},input);
    try{return await verifyUsbRecipientExport(decodeUsbRecipientResponse(output),request,vault.public,account,provenance);}finally{output.fill(0);}
  }finally{input.fill(0);}
}
