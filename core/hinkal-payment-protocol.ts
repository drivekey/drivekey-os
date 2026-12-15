import {getAddress, keccak256, toUtf8Bytes} from 'ethers';
import {z} from 'zod';
import {hinkalExpectedRequestSchema} from './hinkal-prepared-witness';
import {hinkalPaymentIntentSchema,hinkalPaymentIntentV2Schema} from './hinkal-payment-review';
import {hinkalSwapResponseV1Schema,hinkalSwapResponseV2Schema} from './hinkal-swap-protocol';

const schema = z.object({
  kind: z.literal('drivekey-hinkal-payment'), version: z.literal(1),
  requestId: z.string().uuid(), deviceId: z.string().uuid(),
  owner: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress),
  keyProfile: z.literal('hinkal-sdk-v1'), intent: hinkalPaymentIntentSchema,
  expectedRequest: hinkalExpectedRequestSchema, envelope: z.string().min(1).max(65536),
}).strict();
export const hinkalPaymentRequestV1Schema=schema;
export const hinkalPaymentRequestV2Schema=schema.extend({version:z.literal(2),intent:hinkalPaymentIntentV2Schema}).strict();
const anySchema=z.discriminatedUnion('version',[schema,hinkalPaymentRequestV2Schema]);
export function parseHinkalPaymentRequestV1(input:unknown){return schema.parse(input);}
export function parseHinkalPaymentRequestV2(input:unknown){return hinkalPaymentRequestV2Schema.parse(input);}
export function parseHinkalPaymentRequest(input: unknown) { return anySchema.parse(input); }
export type HinkalPaymentRequestV1=z.infer<typeof schema>;
export type HinkalPaymentRequestV2=z.infer<typeof hinkalPaymentRequestV2Schema>;
export type HinkalPaymentRequest = HinkalPaymentRequestV1|HinkalPaymentRequestV2;
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)]));
  return value;
}
export function hinkalPaymentFingerprintV1(input: unknown) {
  return keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal private payment v1', canonical(parseHinkalPaymentRequestV1(input))])));
}
export function hinkalPaymentFingerprintV2(input:unknown){return keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal private payment v2',canonical(parseHinkalPaymentRequestV2(input))])));}
export function hinkalPaymentFingerprint(input:unknown){return parseHinkalPaymentRequest(input).version===1?hinkalPaymentFingerprintV1(input):hinkalPaymentFingerprintV2(input);}
export const hinkalPaymentResponseV1Schema=hinkalSwapResponseV1Schema.extend({kind:z.literal('drivekey-hinkal-payment-response')});
export const hinkalPaymentResponseV2Schema=hinkalSwapResponseV2Schema.extend({kind:z.literal('drivekey-hinkal-payment-response')});
export const hinkalPaymentResponseSchema=z.discriminatedUnion('version',[hinkalPaymentResponseV1Schema,hinkalPaymentResponseV2Schema]);
