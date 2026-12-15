import {z} from 'zod';
const digest=z.string().regex(/^0x[0-9a-f]{64}$/);
// Owner-private proof/signature media only; no scope or execution capability.
export const offlineHinkalProofResultSchema=z.object({kind:z.literal('drivekey-offline-hinkal-proof-result'),version:z.literal(1),
 accountId:digest,fingerprint:digest,response:z.unknown(),bundle:z.unknown()}).strict();
export const offlineHinkalRetainedResultSchema=z.object({kind:z.literal('drivekey-offline-hinkal-retained-result'),version:z.literal(1),
 accountSHA256:z.string().regex(/^[0-9a-f]{64}$/),requestSHA256:z.string().regex(/^[0-9a-f]{64}$/),recoverySHA256:z.string().regex(/^[0-9a-f]{64}$/),
 result:offlineHinkalProofResultSchema}).strict();
// Deliberately outside the canonical result/retention schemas above.
export const offlineOwnedSelfHinkalProofResultSchema=z.object({kind:z.literal('drivekey-offline-owned-self-hinkal-proof-result'),version:z.literal(1),
 mainnetAuthority:z.literal(false),accountId:digest,fingerprint:digest,response:z.unknown(),bundle:z.unknown()}).strict();
export const offlineOwnedSelfHinkalRetainedResultSchema=z.object({kind:z.literal('drivekey-offline-owned-self-hinkal-retained-result'),version:z.literal(1),
 accountSHA256:z.string().regex(/^[0-9a-f]{64}$/),requestSHA256:z.string().regex(/^[0-9a-f]{64}$/),recoverySHA256:z.string().regex(/^[0-9a-f]{64}$/),vaultSHA256:z.string().regex(/^[0-9a-f]{64}$/),result:offlineOwnedSelfHinkalProofResultSchema}).strict();
