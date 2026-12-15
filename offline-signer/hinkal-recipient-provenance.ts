import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
export async function usbRecipientExecutionProvenance(node:string,worker:string){
  const hash=async(file:string)=>{const digest=createHash('sha256');for await(const chunk of createReadStream(file))digest.update(chunk);return digest.digest('hex');};
  return{runtimeSHA256:await hash(node),utilitySHA256:await hash(worker)};
}
