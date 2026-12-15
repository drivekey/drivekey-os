import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {validateUsbRecipientRequest,verifyUsbRecipientBinding} from '../core/hinkal-usb-recipient';
import {encodeUsbRecipientRequest,encodeUsbRecipientResponse} from './hinkal-recipient-codec';
async function main(){
  if(process.argv.length!==2)throw Error('USB receiving parser purpose required.');
  const input=await readBoundedPipe(process.stdin,8192);
  try{const value=parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(input),8192);
    process.stdout.write(value&&typeof value==='object'&&'kind' in value&&value.kind==='drivekey-hinkal-controlled-recipient-binding'
      ?encodeUsbRecipientResponse(await verifyUsbRecipientBinding(value)):encodeUsbRecipientRequest(validateUsbRecipientRequest(value)));
  }finally{input.fill(0);}
}
main().catch(()=>{process.stderr.write('USB receiving metadata rejected.');process.exitCode=1;});
