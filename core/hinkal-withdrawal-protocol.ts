import {z} from 'zod';
import {getAddress,keccak256,toUtf8Bytes} from 'ethers';
import {hinkalExpectedRequestSchema} from './hinkal-prepared-witness';
import {hinkalWithdrawalIntentSchema,hinkalWithdrawalIntentV2Schema} from './hinkal-withdrawal-review';
import {hinkalSwapResponseV1Schema,hinkalSwapResponseV2Schema} from './hinkal-swap-protocol';
const schema=z.object({kind:z.literal('drivekey-hinkal-withdrawal'),version:z.literal(1),requestId:z.string().uuid(),deviceId:z.string().uuid(),
 owner:z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress),keyProfile:z.literal('hinkal-sdk-v1'),intent:hinkalWithdrawalIntentSchema,
 expectedRequest:hinkalExpectedRequestSchema,envelope:z.string().min(1).max(65536)}).strict();
export const hinkalWithdrawalRequestV1Schema=schema;
export const hinkalWithdrawalRequestV2Schema=schema.extend({version:z.literal(2),intent:hinkalWithdrawalIntentV2Schema}).strict();
const anySchema=z.discriminatedUnion('version',[schema,hinkalWithdrawalRequestV2Schema]);
export const parseHinkalWithdrawalRequestV1=(input:unknown)=>schema.parse(input);
export const parseHinkalWithdrawalRequestV2=(input:unknown)=>hinkalWithdrawalRequestV2Schema.parse(input);
export const parseHinkalWithdrawalRequest=(input:unknown)=>anySchema.parse(input);
export type HinkalWithdrawalRequestV1=z.infer<typeof schema>;
export type HinkalWithdrawalRequestV2=z.infer<typeof hinkalWithdrawalRequestV2Schema>;
export type HinkalWithdrawalRequest=HinkalWithdrawalRequestV1|HinkalWithdrawalRequestV2;
function canonical(x:unknown):unknown{return Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)])):x;}
export const hinkalWithdrawalFingerprintV1=(input:unknown)=>keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal private withdrawal v1',canonical(parseHinkalWithdrawalRequestV1(input))])));
export const hinkalWithdrawalFingerprintV2=(input:unknown)=>keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal private withdrawal v2',canonical(parseHinkalWithdrawalRequestV2(input))])));
export const hinkalWithdrawalFingerprint=(input:unknown)=>parseHinkalWithdrawalRequest(input).version===1?hinkalWithdrawalFingerprintV1(input):hinkalWithdrawalFingerprintV2(input);
export const hinkalWithdrawalResponseV1Schema=hinkalSwapResponseV1Schema.extend({kind:z.literal('drivekey-hinkal-withdrawal-response')});
export const hinkalWithdrawalResponseV2Schema=hinkalSwapResponseV2Schema.extend({kind:z.literal('drivekey-hinkal-withdrawal-response')});
export const hinkalWithdrawalResponseSchema=z.discriminatedUnion('version',[hinkalWithdrawalResponseV1Schema,hinkalWithdrawalResponseV2Schema]);
