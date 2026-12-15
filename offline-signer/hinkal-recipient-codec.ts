import {usbRecipientRequestSchema,usbRecipientBindingSchema} from '../core/hinkal-usb-recipient';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {W,R} from './hinkal-boundary-format';
import {encodeHinkalAccount,decodeHinkalAccount} from './hinkal-enrollment-codec';
import {encodeVaultFrame,decodeVaultFrame} from './encrypted-vault-codec';
export const RECIPIENT_REQUEST_LIMIT=4096,RECIPIENT_RESPONSE_LIMIT=8192,RECIPIENT_COMMAND_LIMIT=8192;
const parsed=(text:string,limit:number)=>parseStrictPublicJson(text,limit);
export function encodeUsbRecipientRequest(input:unknown){const w=new W();w.bytes(Buffer.from('DKHNURQ2'));w.text(JSON.stringify(usbRecipientRequestSchema.parse(input)),3072);return w.finish(RECIPIENT_REQUEST_LIMIT);}
export function decodeUsbRecipientRequest(frame:Buffer){const r=new R(frame,RECIPIENT_REQUEST_LIMIT);r.magic('DKHNURQ2');const value=usbRecipientRequestSchema.parse(parsed(r.text(3072),3072));r.end();return value;}
export function encodeUsbRecipientResponse(input:unknown){const w=new W();w.bytes(Buffer.from('DKHNURO2'));w.text(JSON.stringify(usbRecipientBindingSchema.parse(input)),6144);return w.finish(RECIPIENT_RESPONSE_LIMIT);}
export function decodeUsbRecipientResponse(frame:Buffer){const r=new R(frame,RECIPIENT_RESPONSE_LIMIT);r.magic('DKHNURO2');const value=usbRecipientBindingSchema.parse(parsed(r.text(6144),6144));r.end();return value;}
export function encodeUsbRecipientCommand(request:unknown,account:unknown,vault:unknown,fingerprint:string,password:string){
  if(!/^0x[a-f0-9]{64}$/.test(fingerprint)||typeof password!=='string'||password.length>256)throw Error('Invalid USB receiving approval.');
  const w=new W();w.bytes(Buffer.from('DKHNURK2'));w.field(encodeUsbRecipientRequest(request),RECIPIENT_REQUEST_LIMIT);
  w.field(encodeHinkalAccount(account),1024);w.field(encodeVaultFrame(vault),512);w.bytes(Buffer.from(fingerprint.slice(2),'hex'));w.text(password,1024);return w.finish(RECIPIENT_COMMAND_LIMIT);
}
export function decodeUsbRecipientCommand(frame:Buffer){
  const r=new R(frame,RECIPIENT_COMMAND_LIMIT);r.magic('DKHNURK2');const request=decodeUsbRecipientRequest(r.field(RECIPIENT_REQUEST_LIMIT));
  const account=decodeHinkalAccount(r.field(1024)),vault=decodeVaultFrame(r.field(512));const fingerprint='0x'+r.bytes(32).toString('hex'),password=r.text(1024);r.end();
  if(password.length>256)throw Error('Invalid USB receiving credential.');return{request,account,vault,fingerprint,password};
}
