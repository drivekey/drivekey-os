import {getAddress, keccak256, toUtf8Bytes} from 'ethers';
import {z} from 'zod';
import {hinkalExpectedRequestSchema} from './hinkal-prepared-witness';
import {hinkalSwapIntentSchema,hinkalSwapIntentV2Schema} from './hinkal-swap-review';
import {hinkalReverseSwapIntentSchema,hinkalReverseSwapIntentV2Schema} from './hinkal-reverse-swap-review';
const requestSchema = z.object({
  kind: z.literal('drivekey-hinkal-swap'), version: z.literal(1),
  requestId: z.string().uuid(), deviceId: z.string().uuid(),
  owner: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(getAddress),
  keyProfile: z.literal('hinkal-sdk-v1'), intent: z.union([hinkalSwapIntentSchema,hinkalReverseSwapIntentSchema]),
  expectedRequest: hinkalExpectedRequestSchema, envelope: z.string().min(1).max(65536),
}).strict();
export const hinkalSwapRequestV1Schema=requestSchema;
export const hinkalSwapRequestV2Schema=requestSchema.extend({version:z.literal(2),intent:z.union([hinkalSwapIntentV2Schema,hinkalReverseSwapIntentV2Schema])}).strict();
const anySchema=z.discriminatedUnion('version',[requestSchema,hinkalSwapRequestV2Schema]);
export type HinkalSwapRequestV1=z.infer<typeof requestSchema>;
export type HinkalSwapRequestV2=z.infer<typeof hinkalSwapRequestV2Schema>;
export type HinkalSwapRequest = HinkalSwapRequestV1|HinkalSwapRequestV2;
export function parseHinkalSwapRequestV1(input:unknown){return requestSchema.parse(input);}
export function parseHinkalSwapRequestV2(input:unknown){return hinkalSwapRequestV2Schema.parse(input);}
export function parseHinkalSwapRequest(input: unknown) { return anySchema.parse(input); }
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonical(item)]));
  return value;
}
export function hinkalSwapFingerprintV1(input: unknown) {
  return keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal private swap v1', canonical(parseHinkalSwapRequestV1(input))])));
}
export function hinkalSwapFingerprintV2(input:unknown){return keccak256(toUtf8Bytes(JSON.stringify(['DriveKey Hinkal private swap v2',canonical(parseHinkalSwapRequestV2(input))])));}
export function hinkalSwapFingerprint(input:unknown){return parseHinkalSwapRequest(input).version===1?hinkalSwapFingerprintV1(input):hinkalSwapFingerprintV2(input);}
const field = z.string().regex(/^(0|[1-9][0-9]{0,77})$/);
export const hinkalSwapResponseV1Schema = z.object({
  kind: z.literal('drivekey-hinkal-swap-response'), version: z.literal(1),
  requestId: z.string().uuid(), deviceId: z.string().uuid(), owner: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  fingerprint: z.string().regex(/^0x[0-9a-f]{64}$/), keyProfile: z.literal('hinkal-sdk-v1'),
  jobId: z.string().min(1).max(256), signedMessageHash: field, signedAt: z.string().datetime(),
  spendingPublicKey: z.tuple([field, field]), eddsaSignature: z.object({R8: z.tuple([field, field]), S: field}).strict(),
  chainId: z.literal(1),
}).strict();
export const hinkalSwapResponseV2Schema=hinkalSwapResponseV1Schema.extend({version:z.literal(2)}).strict();
export const hinkalSwapResponseSchema=z.discriminatedUnion('version',[hinkalSwapResponseV1Schema,hinkalSwapResponseV2Schema]);
