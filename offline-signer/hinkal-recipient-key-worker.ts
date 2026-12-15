import {readBoundedPipe} from './bounded-pipe';
import {decodeUsbRecipientCommand,encodeUsbRecipientResponse,RECIPIENT_COMMAND_LIMIT} from './hinkal-recipient-codec';
import {exportUsbRecipient} from './hinkal-recipient-key-core';
import {usbRecipientExecutionProvenance} from './hinkal-recipient-provenance';
async function main(){
  if(process.platform!=='linux'||process.argv.length!==2)throw Error('Offline USB receiving purpose required.');
  const provenance=await usbRecipientExecutionProvenance(process.execPath,process.argv[1]);
  const frame=await readBoundedPipe(process.stdin,RECIPIENT_COMMAND_LIMIT);
  try{const input=decodeUsbRecipientCommand(frame);process.stdout.write(encodeUsbRecipientResponse(await exportUsbRecipient(input.request,input.account,input.vault,input.password,input.fingerprint,provenance)));}
  finally{frame.fill(0);}
}
main().catch(()=>{process.stderr.write('USB receiving export rejected.');process.exitCode=1;});
