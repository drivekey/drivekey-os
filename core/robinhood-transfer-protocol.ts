// Robinhood Chain transfers for the combined USB signer: native ETH and the two pinned proxy tokens.
// One exact transaction per request. No contract calls, swaps, approvals or batches.
import {z} from 'zod';
import {Interface, Transaction, ZeroAddress, formatEther, formatUnits, getAddress, keccak256, parseEther, verifyMessage} from 'ethers';
import {multiPublicSchema} from './multi-public-schema';
import {ROBINHOOD_WETH_IDENTITY, ROBINHOOD_USDG_IDENTITY, verifyRobinhoodTokenIdentity} from './robinhood-proxy-identity';

export const RH_TRANSFER_CHAIN_ID = 4663 as const;
export const RH_TRANSFER_TTL = 20 * 60_000;
export const RH_TRANSFER_MAX_FEE = parseEther('0.001');
export const RH_TRANSFER_NETWORK = 'Robinhood Chain / chain 4663';
export const RH_TRANSFER_FILES = Object.freeze({request: 'unsigned-robinhood-transfer.json', response: 'signed-robinhood-transfer.json'});
const TOKENS = Object.freeze({WETH: ROBINHOOD_WETH_IDENTITY, USDG: ROBINHOOD_USDG_IDENTITY});
const ERC20 = new Interface(['function transfer(address to,uint256 amount) returns(bool)']);

const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(v => {try {return getAddress(v) !== ZeroAddress;} catch {return false;}});
const quantity = z.string().max(78).regex(/^[1-9][0-9]*$/).refine(v => BigInt(v) < 2n ** 256n);
const digest = z.string().regex(/^0x[0-9a-f]{64}$/);
const common = {version: z.literal(1), network: z.literal('robinhood'), chainId: z.literal(RH_TRANSFER_CHAIN_ID), kind: z.literal('transfer'),
  requestId: z.string().uuid(), deviceId: z.string().uuid(), createdAt: z.string().datetime(), expiresAt: z.string().datetime(),
  from: address, recipient: address, amount: quantity, unsignedTransaction: z.string().max(1024).regex(/^0x(?:[0-9a-f]{2})+$/), fingerprint: digest};
export const rhNativeTransferSchema = z.object({...common, asset: z.literal('ETH')}).strict();
export const rhTokenTransferSchema = z.object({...common, asset: z.enum(['WETH', 'USDG']), token: address, proxyCodeHash: digest,
  implementation: z.string().regex(/^0x[0-9a-f]{40}$/), implementationCodeHash: digest}).strict();
export const rhTransferSchema = z.union([rhNativeTransferSchema, rhTokenTransferSchema]);
export type RhTransferRequest = z.infer<typeof rhTransferSchema>;
export const rhTransferResponseSchema = z.object({version: z.literal(1), requestId: z.string().uuid(), deviceId: z.string().uuid(), fingerprint: digest,
  signedAt: z.string().datetime(), rawSignedTransaction: z.string().max(2048).regex(/^0x(?:[0-9a-f]{2})+$/),
  approvalSignature: z.string().regex(/^0x[0-9a-fA-F]{130}$/), transactionHash: digest}).strict();
export type RhTransferResponse = z.infer<typeof rhTransferResponseSchema>;

export function rhTransferFingerprint(r: Omit<RhTransferRequest, 'fingerprint'> | RhTransferRequest): string {
  const entries = Object.entries(r).filter(([key]) => key !== 'fingerprint').sort(([a], [b]) => a.localeCompare(b, 'en'));
  return keccak256(new TextEncoder().encode(JSON.stringify(['DriveKey Robinhood transfer v1', entries])));
}
export function rhTransferApproval(r: RhTransferRequest): string {return 'DriveKey Robinhood transfer approval v1\n' + r.fingerprint;}
export function rhTransferDecimals(r: RhTransferRequest): number {return r.asset === 'ETH' ? 18 : TOKENS[r.asset].decimals;}

/** The closed list of refusal reasons the stick may name. Only the index of a reason ever crosses a process boundary. */
export const RH_REFUSAL_REASONS = Object.freeze(['wrong-network', 'token-mismatch', 'fee-too-high', 'expired', 'other-wallet', 'not-plain-transfer'] as const);
export type RhRefusalReason = typeof RH_REFUSAL_REASONS[number];
export class RhTransferRefusal extends Error {
  constructor(readonly reason: RhRefusalReason, message: string) {super(message); this.name = 'RhTransferRefusal';}
}
const refuse = (reason: RhRefusalReason, message: string) => new RhTransferRefusal(reason, message);

/** Rebuilds the one allowed transaction from the reviewed fields; byte equality rejects everything else. */
export function validateRhTransfer(input: unknown, now = Date.now(), checkExpiry = true): RhTransferRequest {
  // Named first, so that a request for another network is refused as such and not as a malformed file.
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    const named = input as {chainId?: unknown; network?: unknown};
    if ((typeof named.chainId === 'number' && named.chainId !== RH_TRANSFER_CHAIN_ID) || (typeof named.network === 'string' && named.network !== 'robinhood')) throw refuse('wrong-network', 'Request is for another network.');
  }
  const r = rhTransferSchema.parse(input);
  if (Date.parse(r.expiresAt) - Date.parse(r.createdAt) !== RH_TRANSFER_TTL || Date.parse(r.createdAt) > now + 60_000) throw Error('Invalid request lifetime or clock.');
  if (checkExpiry && now >= Date.parse(r.expiresAt)) throw refuse('expired', 'Request expired. Prepare a fresh request.');
  if (rhTransferFingerprint(r) !== r.fingerprint) throw Error('Request fingerprint mismatch.');
  if (getAddress(r.from) === getAddress(r.recipient)) throw Error('Self transfers are unsupported.');
  const tx = Transaction.from(r.unsignedTransaction);
  if (tx.chainId !== BigInt(RH_TRANSFER_CHAIN_ID)) throw refuse('wrong-network', 'Only one plain Robinhood Chain transfer is supported.');
  if (tx.signature || tx.unsignedSerialized !== r.unsignedTransaction || tx.type !== 2 ||
      tx.accessList?.length || tx.authorizationList?.length || !tx.to) throw refuse('not-plain-transfer', 'Only one plain Robinhood Chain transfer is supported.');
  if (tx.gasLimit < 21_000n || tx.gasLimit > 2_000_000n || !tx.maxFeePerGas || tx.maxFeePerGas <= 0n || tx.maxPriorityFeePerGas === null ||
      tx.maxPriorityFeePerGas > tx.maxFeePerGas || tx.nonce > 4_294_967_295) throw Error('Fee or nonce policy exceeded.');
  if (tx.gasLimit * tx.maxFeePerGas > RH_TRANSFER_MAX_FEE) throw refuse('fee-too-high', 'Fee or nonce policy exceeded.');
  if (r.asset === 'ETH') {
    if (getAddress(tx.to) !== getAddress(r.recipient) || tx.value !== BigInt(r.amount) || tx.data !== '0x') throw refuse('not-plain-transfer', 'Transaction is not the exact reviewed ETH transfer.');
  } else {
    const pin = TOKENS[r.asset];
    if (getAddress(r.token) !== pin.token) throw refuse('token-mismatch', 'Token is not the pinned ' + r.asset + ' contract.');
    try {verifyRobinhoodTokenIdentity(r.token, r.proxyCodeHash, r.implementation, r.implementationCodeHash);}
    catch (error) {throw refuse('token-mismatch', error instanceof Error ? error.message : 'Token identity mismatch.');}
    if (getAddress(tx.to) !== pin.token) throw refuse('token-mismatch', 'Token contract or recipient mismatch.');
    if (tx.value !== 0n || getAddress(r.recipient) === pin.token) throw refuse('not-plain-transfer', 'Token contract or recipient mismatch.');
    if (tx.data !== ERC20.encodeFunctionData('transfer', [getAddress(r.recipient), BigInt(r.amount)])) throw refuse('not-plain-transfer', 'Calldata is not the exact reviewed transfer.');
  }
  return r;
}

export function verifyRhTransferResponse(input: unknown, request: unknown, wallet: unknown, now = Date.now(), checkExpiry = true): RhTransferResponse {
  const r = validateRhTransfer(request, now, checkExpiry), w = multiPublicSchema.parse(wallet), s = rhTransferResponseSchema.parse(input);
  if (r.deviceId !== w.deviceId || s.deviceId !== w.deviceId || s.requestId !== r.requestId || s.fingerprint !== r.fingerprint) throw Error('Response context mismatch.');
  if (Date.parse(s.signedAt) < Date.parse(r.createdAt) - 60_000 || Date.parse(s.signedAt) >= Date.parse(r.expiresAt) || Date.parse(s.signedAt) > now + 60_000) throw Error('Invalid signing time.');
  const tx = Transaction.from(s.rawSignedTransaction), owner = getAddress(w.evmAddress);
  if (getAddress(r.from) !== owner || tx.from !== owner || tx.unsignedSerialized !== r.unsignedTransaction || tx.hash !== s.transactionHash ||
      getAddress(verifyMessage(rhTransferApproval(r), s.approvalSignature)) !== owner) throw Error('Wrong signer or altered signed transaction.');
  return s;
}

/** Every value is a string; the desktop shows each one and gates approval on this exact key set. */
export function rhTransferReview(input: unknown, checkExpiry = true): Record<string, string> {
  const r = validateRhTransfer(input, Date.now(), checkExpiry), tx = Transaction.from(r.unsignedTransaction), fee = tx.gasLimit * tx.maxFeePerGas!;
  const review: Record<string, string> = {action: 'payment', network: RH_TRANSFER_NETWORK, from: getAddress(r.from), recipient: getAddress(r.recipient), asset: r.asset,
    tokenContract: r.asset === 'ETH' ? 'Native ETH' : TOKENS[r.asset].token, amount: formatUnits(r.amount, rhTransferDecimals(r)) + ' ' + r.asset, baseUnits: r.amount,
    gasLimit: tx.gasLimit.toString(), maximumFeePerGasWei: tx.maxFeePerGas!.toString(), maximumPriorityFeePerGasWei: tx.maxPriorityFeePerGas!.toString(),
    maximumFee: formatEther(fee) + ' ETH', nonce: String(tx.nonce), deadlineUTC: r.expiresAt, fingerprint: r.fingerprint};
  if (r.asset === 'ETH') review.maximumDebit = formatEther(BigInt(r.amount) + fee) + ' ETH';
  else {
    review.proxyCodeHash = r.proxyCodeHash; review.implementation = r.implementation; review.implementationCodeHash = r.implementationCodeHash;
    review.identityWarning = 'Upgradeable token. The online check must confirm this exact implementation again before sending. Approval cannot prevent an upgrade after that check.';
  }
  review.warning = 'Expiry cannot revoke signed bytes. Verify the complete recipient independently.';
  return review;
}

/** Online side only: builds the unsigned request. The signer never calls this. */
export function buildRhTransfer(input: {asset: 'ETH' | 'WETH' | 'USDG'; deviceId: string; from: string; recipient: string; amount: bigint; nonce: number; gasLimit: bigint;
  maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; identity?: {proxyCodeHash: string; implementation: string; implementationCodeHash: string}; now?: number; requestId?: string}): RhTransferRequest {
  const now = input.now ?? Date.now(), token = input.asset === 'ETH' ? null : TOKENS[input.asset];
  const tx = Transaction.from({type: 2, chainId: RH_TRANSFER_CHAIN_ID, nonce: input.nonce, gasLimit: input.gasLimit, maxFeePerGas: input.maxFeePerGas,
    maxPriorityFeePerGas: input.maxPriorityFeePerGas, to: token ? token.token : getAddress(input.recipient), value: token ? 0n : input.amount,
    data: token ? ERC20.encodeFunctionData('transfer', [getAddress(input.recipient), input.amount]) : '0x'});
  const base = {version: 1 as const, network: 'robinhood' as const, chainId: RH_TRANSFER_CHAIN_ID, kind: 'transfer' as const, requestId: input.requestId ?? crypto.randomUUID(),
    deviceId: input.deviceId, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + RH_TRANSFER_TTL).toISOString(), from: getAddress(input.from),
    recipient: getAddress(input.recipient), amount: input.amount.toString(), unsignedTransaction: tx.unsignedSerialized};
  const body = token ? {...base, asset: input.asset as 'WETH' | 'USDG', token: token.token, proxyCodeHash: input.identity!.proxyCodeHash,
    implementation: input.identity!.implementation.toLowerCase(), implementationCodeHash: input.identity!.implementationCodeHash} : {...base, asset: 'ETH' as const};
  return validateRhTransfer({...body, fingerprint: rhTransferFingerprint(body as Omit<RhTransferRequest, 'fingerprint'>)}, now);
}
