// Public Ethereum customer pairing protocol. No key access, profile IO or
// transaction authorization. Native storage must authenticate/consume pending
// requests; a structurally valid context is not proof of an installed release.
import {getAddress, sha256 as sha256Digest, Signature, toUtf8Bytes, verifyMessage} from 'ethers';
import {z} from 'zod';
import {multiPublicSchema} from './multi-public-schema';
import {parseStrictPublicJson} from './strict-public-json';

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const timestamp = z.string().datetime();
const amount = z.string().regex(/^[1-9][0-9]{0,14}$/);
export const CUSTOMER_ENROLLMENT_MAX_BYTES = 16384;
export const CUSTOMER_ENROLLMENT_MAX_LIFETIME_MS = 86400000;
export const CUSTOMER_ENROLLMENT_CAPABILITIES = [
  'ethereum-payments', 'ethereum-uniswap', 'ethereum-lifi', 'ethereum-weth',
  'ethereum-exact-approvals', 'hinkal-deposits', 'hinkal-private-payments',
  'hinkal-own-transfers', 'hinkal-withdrawals', 'hinkal-private-swaps',
] as const;
const capabilities = z.array(z.enum(CUSTOMER_ENROLLMENT_CAPABILITIES)).min(1)
  .max(CUSTOMER_ENROLLMENT_CAPABILITIES.length).refine(values =>
    values.every((value, index) => index === 0 || values[index - 1] < value),
  'Capabilities must be unique and sorted');

export const customerReleaseBindingSchema = z.object({
  releaseId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/),
  clientSha256: digest, usbImageSha256: digest, protocolPolicySha256: digest,
}).strict();
export type CustomerReleaseBinding = z.infer<typeof customerReleaseBindingSchema>;

export const customerEnrollmentLimitsSchema = z.object({
  maximumAggregateDebitUsdMicros: amount,
  maximumRouteDebitUsdMicros: amount,
  maximumChargedFeesUsdMicros: amount,
  maximumSlippageBps: z.number().int().min(0).max(100),
  approvalPolicy: z.literal('exact-bounded-only'),
  maximumConcurrentFundedOperations: z.literal(1),
  automaticRebroadcast: z.literal(false),
}).strict().superRefine((value, context) => {
  if (BigInt(value.maximumRouteDebitUsdMicros) > BigInt(value.maximumAggregateDebitUsdMicros))
    context.addIssue({code: 'custom', message: 'Route limit exceeds aggregate limit'});
  if (BigInt(value.maximumChargedFeesUsdMicros) > BigInt(value.maximumRouteDebitUsdMicros))
    context.addIssue({code: 'custom', message: 'Charged fee limit exceeds route limit'});
});
export type CustomerEnrollmentLimits = z.infer<typeof customerEnrollmentLimitsSchema>;

export const customerEnrollmentRequestSchema = z.object({
  kind: z.literal('drivekey-customer-enrollment-request'), version: z.literal(1),
  chainId: z.literal(1), requestId: z.string().uuid(), installationId: z.string().uuid(),
  nonce: digest, createdAt: timestamp, expiresAt: timestamp,
  release: customerReleaseBindingSchema, capabilities,
  limits: customerEnrollmentLimitsSchema,
  // Null supports preparing this request before the offline wallet exists.
  expectedWallet: multiPublicSchema.nullable(),
}).strict();
export type CustomerEnrollmentRequest = z.infer<typeof customerEnrollmentRequestSchema>;

export const customerEnrollmentApprovalSchema = z.object({
  kind: z.literal('drivekey-customer-enrollment-approval'), version: z.literal(1),
  requestSha256: digest, installationId: z.string().uuid(),
  wallet: multiPublicSchema, approvedAt: timestamp,
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
}).strict();
export type CustomerEnrollmentApproval = z.infer<typeof customerEnrollmentApprovalSchema>;

export const customerPendingEnrollmentSchema = z.object({
  state: z.enum(['pending', 'consumed', 'held']),
  installationId: z.string().uuid(), requestId: z.string().uuid(), nonce: digest,
  requestSha256: digest, release: customerReleaseBindingSchema,
}).strict();
export type CustomerPendingEnrollment = z.infer<typeof customerPendingEnrollmentSchema>;

function sha256(value: string) { return sha256Digest(toUtf8Bytes(value)).slice(2); }
function safeTime(now: number) {
  if (!Number.isSafeInteger(now) || now < 0) throw Error('Invalid customer enrollment clock.');
  return now;
}

export function parseCustomerEnrollmentPublicFile(text: string) {
  return z.union([customerEnrollmentRequestSchema, customerEnrollmentApprovalSchema]).parse(
    parseStrictPublicJson(text, CUSTOMER_ENROLLMENT_MAX_BYTES, 128));
}

export function customerEnrollmentRequestSha256(input: unknown) {
  // The strict schema fixes property order and rejects unknown fields.
  return sha256(JSON.stringify(customerEnrollmentRequestSchema.parse(input)));
}

export function customerEnrollmentWalletSha256(input: unknown) {
  return sha256(JSON.stringify(multiPublicSchema.parse(input)));
}

export function validateCustomerEnrollmentRequest(input: unknown, nowMs = Date.now()) {
  const request = customerEnrollmentRequestSchema.parse(input), now = safeTime(nowMs);
  const created = Date.parse(request.createdAt), expires = Date.parse(request.expiresAt);
  if (created > now || expires <= now || expires <= created ||
      expires - created > CUSTOMER_ENROLLMENT_MAX_LIFETIME_MS)
    throw Error('Customer enrollment request is invalid or expired.');
  return request;
}

/** This message enrolls an identity/limit policy only. Never sign it in the
 * browser; the purpose-specific offline worker must revalidate and review it. */
export function customerEnrollmentSigningMessage(requestInput: unknown, walletInput: unknown, approvedAt: string) {
  const approved = Date.parse(timestamp.parse(approvedAt));
  const request = validateCustomerEnrollmentRequest(requestInput, approved);
  const wallet = multiPublicSchema.parse(walletInput);
  if (Date.parse(wallet.createdAt) > approved)
    throw Error('Customer wallet was created after its purported approval.');
  const walletSha256 = customerEnrollmentWalletSha256(wallet);
  if (request.expectedWallet && customerEnrollmentWalletSha256(request.expectedWallet) !== walletSha256)
    throw Error('Customer enrollment belongs to another complete wallet identity.');
  return 'DriveKey customer enrollment v1\n' + JSON.stringify({
    chainId: 1, requestSha256: customerEnrollmentRequestSha256(request),
    installationId: request.installationId, walletSha256, approvedAt,
  }) + '\nEnroll this Ethereum identity and the exact displayed policy only. ' +
    'No transaction, token allowance, funding, automatic retry or rebroadcast is authorized.';
}

/** Cryptographic evidence only. `pending` must come from the authenticated
 * Native journal, and must be atomically consumed with the pairing commit.
 * This function cannot establish that provenance or perform that commit. */
export function verifyCustomerEnrollmentApproval(requestInput: unknown, approvalInput: unknown,
  context: {pending: CustomerPendingEnrollment; nowMs?: number}) {
  const now = safeTime(context.nowMs ?? Date.now());
  const request = validateCustomerEnrollmentRequest(requestInput, now);
  const approval = customerEnrollmentApprovalSchema.parse(approvalInput);
  const pending = customerPendingEnrollmentSchema.parse(context.pending);
  const requestSha256 = customerEnrollmentRequestSha256(request);
  if (pending.state !== 'pending') throw Error('Customer enrollment request is already consumed or held.');
  if (pending.installationId !== request.installationId || pending.requestId !== request.requestId ||
      pending.nonce !== request.nonce || pending.requestSha256 !== requestSha256 ||
      JSON.stringify(pending.release) !== JSON.stringify(request.release) ||
      approval.installationId !== request.installationId || approval.requestSha256 !== requestSha256)
    throw Error('Customer enrollment differs from the exact pending installation request.');
  if (Date.parse(approval.approvedAt) > now) throw Error('Customer enrollment approval is from the future.');
  const message = customerEnrollmentSigningMessage(request, approval.wallet, approval.approvedAt);
  const signature = Signature.from(approval.signature);
  if (signature.serialized.toLowerCase() !== approval.signature.toLowerCase() ||
      getAddress(verifyMessage(message, signature)) !== getAddress(approval.wallet.evmAddress))
    throw Error('Customer enrollment Ethereum owner signature is invalid.');
  return Object.freeze({
    status: 'wallet-signature-verified-pending-native-commit' as const,
    requestSha256, walletSha256: customerEnrollmentWalletSha256(approval.wallet),
    approvalSha256: sha256(JSON.stringify(approval)),
    installationId: request.installationId, requestId: request.requestId, nonce: request.nonce,
    release: Object.freeze({...request.release}), wallet: Object.freeze({...approval.wallet}), approvedAt: approval.approvedAt,
    capabilities: Object.freeze([...request.capabilities]), limits: Object.freeze({...request.limits}),
    walletControlVerified: 'ethereum-only' as const,
    transactionAuthorized: false as const, financialAdmission: false as const,
    profileInitialized: false as const,
  });
}
