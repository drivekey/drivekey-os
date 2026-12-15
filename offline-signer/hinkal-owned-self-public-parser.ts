import {z} from 'zod';
import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {ownedSelfHinkalPaymentRequestSchema,ownedSelfHinkalRecoverySchema} from '../core/hinkal-owned-self-payment';
import {ownedSelfHinkalWithdrawalRequestSchema} from '../core/hinkal-owned-self-withdrawal';
import {ownedSelfHinkalSwapRequestSchema} from '../core/hinkal-owned-self-swap';
import {ownedSelfTransactionContextSchema} from '../core/hinkal-owned-self-transaction';
const schema=z.object({kind:z.literal('drivekey-owned-self-public-parse'),version:z.literal(1),requestBase64:z.string().max(21848),recoveryBase64:z.string().max(2732),transactionContextBase64:z.string().max(5464).optional()}).strict();
function decoded(value:string,maximum:number){
 if(!value.length||!/^[A-Za-z0-9+/]*={0,2}$/.test(value)||value.length%4!==0)throw Error('Canonical bounded base64 required.');
 const bytes=Buffer.from(value,'base64');if(!bytes.length||bytes.length>maximum||bytes.toString('base64')!==value)throw Error('Canonical bounded base64 required.');return bytes;
}
async function run(){
 if(process.argv.length!==2)throw Error('Fixed owned Self public-parser purpose required.');
 const frame=await readBoundedPipe(process.stdin,32768);let request:Buffer|undefined,recovery:Buffer|undefined,context:Buffer|undefined,output:Buffer|undefined;
 try{
  const command=schema.parse(parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true}).decode(frame),32768));request=decoded(command.requestBase64,16384);recovery=decoded(command.recoveryBase64,2048);
  const json=(bytes:Buffer,limit:number)=>parseStrictPublicJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),limit);
  if(command.transactionContextBase64!==undefined)context=decoded(command.transactionContextBase64,4096);
  const requestValue=json(request,16384);
  const kind=(requestValue as {kind?:unknown})?.kind;
  const requestSchema=kind==='drivekey-owned-self-hinkal-swap'?ownedSelfHinkalSwapRequestSchema
   :kind==='drivekey-owned-self-hinkal-withdrawal'?ownedSelfHinkalWithdrawalRequestSchema:ownedSelfHinkalPaymentRequestSchema;
  output=Buffer.from(JSON.stringify({request:requestSchema.parse(requestValue),recovery:ownedSelfHinkalRecoverySchema.parse(json(recovery,2048)),...(context?{context:ownedSelfTransactionContextSchema.parse(json(context,4096))}:{})}));
  if(output.length>32768)throw Error('Bounded owned Self parser output required.');
  await new Promise<void>((resolve,reject)=>process.stdout.write(output!,error=>error?reject(error):resolve()));
 }finally{frame.fill(0);request?.fill(0);recovery?.fill(0);context?.fill(0);output?.fill(0);}
}
run().catch(()=>{process.stderr.write('Owned Self request/recovery rejected.');process.exitCode=1;});
