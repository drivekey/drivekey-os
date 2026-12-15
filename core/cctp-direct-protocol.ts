import {z} from 'zod';
import {Interface, Transaction, getAddress, keccak256, verifyMessage, ZeroAddress} from 'ethers';
import {PublicKey} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {multiPublicSchema} from './multi-public-schema';
import {CCTP_DIRECT as C, CCTP_DIRECT_TTL} from './cctp-direct-constants';
import {bindCctpDirectAttestedMessage, cctpEvm32, cctpSol32, verifyCctpDirectAttestation} from './cctp-direct-message';
import {cctpCanonicalAta, cctpDirectBurnInstruction, cctpDirectReceiveInstruction} from './cctp-direct-instructions';
import {decodeCctpDirectSolana, encodeCctpDirectSolana} from './cctp-direct-solana-wire';
const address = z.string().max(42).refine(a => {try {return getAddress(a) !== ZeroAddress;} catch {return false;}});
const pub = z.string().max(44).refine(a => {try {return new PublicKey(a).toBase58() === a;} catch {return false;}});
const quantity = z.string().regex(/^(0|[1-9][0-9]{0,19})$/).refine(n => BigInt(n) <= 2n ** 64n - 1n);
const digest = z.string().regex(/^0x[0-9a-f]{64}$/);
const message = z.string().regex(/^0x[0-9a-f]{752}$/), attestation = z.string().regex(/^0x(?:[0-9a-f]{130}){1,32}$/);
const attesters = z.object({enabled: z.array(address).min(1).max(64), threshold: z.number().int().min(1).max(32)}).strict();
const common = {version: z.literal(1), kind: z.literal('cctp-direct-request'), routeId: z.string().uuid(), requestId: z.string().uuid(), deviceId: z.string().uuid(), createdAt: z.string().datetime(), expiresAt: z.string().datetime(), fingerprint: digest, amount: quantity, standardFeeBps: z.literal(0), maxFee: z.literal('0'), minFinalityThreshold: z.literal(2000), destinationCaller: z.literal(C.zero32)};
export const cctpDirectEvmSchema = z.object({...common, network: z.literal('ethereum'), chainId: z.literal(1), action: z.enum(['approval', 'revoke', 'burn', 'receive']), from: address, sourceOwner: z.string().max(44), recipientOwner: z.string().max(44), unsignedTransaction: z.string().regex(/^0x[0-9a-f]+$/).max(16384), sourceMessage: message.nullable(), attestedMessage: message.nullable(), attestation: attestation.nullable(), attesters: attesters.nullable()}).strict();
export const cctpDirectSolanaSchema = z.object({...common, network: z.literal('solana'), genesisHash: z.literal(C.solanaGenesis), transactionVersion: z.literal(1), action: z.enum(['burn', 'receive']), from: pub, sourceOwner: z.string().max(44), recipientOwner: z.string().max(44), nonceAccount: pub, nonceValue: pub, nonceAuthority: pub, auxiliaryPublicKey: pub.nullable(), feeRecipientOwner: pub.nullable(), computeUnitLimit: z.number().int().min(1).max(1400000), loadedAccountsDataSizeLimit: z.number().int().min(32768).max(16777216), priorityFeeLamports: quantity, maximumFeeLamports: quantity, maximumRentLamports: quantity, unsignedTransaction: z.string().max(5464), sourceMessage: message.nullable(), attestedMessage: message.nullable(), attestation: attestation.nullable(), attesters: attesters.nullable()}).strict();
export const cctpDirectRequestSchema = z.discriminatedUnion('network', [cctpDirectEvmSchema, cctpDirectSolanaSchema]);
export type CctpDirectRequest = z.infer<typeof cctpDirectRequestSchema>;
export type CctpDirectEvmRequest = z.infer<typeof cctpDirectEvmSchema>;
export type CctpDirectSolanaRequest = z.infer<typeof cctpDirectSolanaSchema>;
export const CCTP_DIRECT_ABI = new Interface(['function depositForBurn(uint256 amount,uint32 destinationDomain,bytes32 mintRecipient,address burnToken,bytes32 destinationCaller,uint256 maxFee,uint32 minFinalityThreshold)', 'function receiveMessage(bytes message,bytes attestation) returns(bool)', 'function approve(address spender,uint256 amount) returns(bool)', 'event MessageSent(bytes message)', 'event MessageReceived(address indexed caller,uint32 sourceDomain,bytes32 indexed nonce,bytes32 sender,uint32 indexed finalityThresholdExecuted,bytes messageBody)', 'event Transfer(address indexed from,address indexed to,uint256 value)', 'event Approval(address indexed owner,address indexed spender,uint256 value)']);
export function canonicalCctpDirectJson(value: unknown): string {if (value === null || typeof value !== 'object') return JSON.stringify(value); if (Array.isArray(value)) return '[' + value.map(canonicalCctpDirectJson).join(',') + ']'; return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => JSON.stringify(k) + ':' + canonicalCctpDirectJson(v)).join(',') + '}';}
export function cctpDirectFingerprint(input: Omit<CctpDirectRequest, 'fingerprint'> | CctpDirectRequest) {const {fingerprint: _unused, ...body} = input as CctpDirectRequest; return keccak256(new TextEncoder().encode(canonicalCctpDirectJson(['DriveKey direct Standard CCTP v1', body])));}
export const cctpDirectApproval = (r: CctpDirectRequest) => 'DriveKey direct Standard CCTP approval v1\n' + r.fingerprint;
export function cctpDirectEvmCall(r: CctpDirectEvmRequest) {
  if (r.action === 'approval' || r.action === 'revoke') return {to: C.ethereumUsdc, value: 0n, data: CCTP_DIRECT_ABI.encodeFunctionData('approve', [C.ethereumMessenger, r.action === 'revoke' ? 0n : BigInt(r.amount)])};
  if (r.action === 'burn') return {to: C.ethereumMessenger, value: 0n, data: CCTP_DIRECT_ABI.encodeFunctionData('depositForBurn', [r.amount, 5, cctpSol32(cctpCanonicalAta(r.recipientOwner)), C.ethereumUsdc, C.zero32, 0, 2000])};
  return {to: C.ethereumTransmitter, value: 0n, data: CCTP_DIRECT_ABI.encodeFunctionData('receiveMessage', [r.attestedMessage, r.attestation])};
}
export function cctpDirectSolanaUnsigned(r: CctpDirectSolanaRequest) {
  const ix = r.action === 'burn' ? cctpDirectBurnInstruction(r.from, r.auxiliaryPublicKey!, r.recipientOwner, r.amount) : cctpDirectReceiveInstruction(r.from, r.recipientOwner, r.feeRecipientOwner!, r.attestedMessage!, r.attestation!);
  return encodeCctpDirectSolana(r.from, r.auxiliaryPublicKey, {account: r.nonceAccount, value: r.nonceValue, authority: r.nonceAuthority}, ix, {computeUnitLimit: r.computeUnitLimit, loadedAccountsDataSizeLimit: r.loadedAccountsDataSizeLimit, priorityFeeLamports: BigInt(r.priorityFeeLamports)});
}
export function validateCctpDirectRequest(input: unknown, now = Date.now(), checkExpiry = true): CctpDirectRequest {
  const r = cctpDirectRequestSchema.parse(input), created = Date.parse(r.createdAt), expires = Date.parse(r.expiresAt);
  if (!Number.isSafeInteger(now) || now < 0 || created > now + 60000 || expires - created !== CCTP_DIRECT_TTL || checkExpiry && now >= expires || BigInt(r.amount) < 1n) throw Error('Invalid CCTP amount, application lifetime or clock.');
  const receive = r.action === 'receive', sourceDomain = r.network === 'ethereum' ? (receive ? 5 : 0) : (receive ? 0 : 5);
  if (sourceDomain === 0) {address.parse(r.sourceOwner); pub.parse(r.recipientOwner);} else {pub.parse(r.sourceOwner); address.parse(r.recipientOwner);}
  if (!receive && r.from !== r.sourceOwner) throw Error('CCTP burn/permission belongs to another source owner.');
  if (receive) {
    if (!r.sourceMessage || !r.attestedMessage || !r.attestation || !r.attesters) throw Error('CCTP receive requires preserved source message and configured quorum.');
    const m = bindCctpDirectAttestedMessage(r.sourceMessage, r.attestedMessage);
    const sourceOwner = sourceDomain === 0 ? cctpEvm32(r.sourceOwner) : cctpSol32(r.sourceOwner), target = sourceDomain === 0 ? cctpSol32(cctpCanonicalAta(r.recipientOwner)) : cctpEvm32(r.recipientOwner);
    if (m.sourceDomain !== sourceDomain || m.messageSender !== sourceOwner || m.mintRecipient !== target || m.amount !== r.amount) throw Error('CCTP message differs from exact route identities or amount.');
    verifyCctpDirectAttestation(r.attestedMessage, r.attestation, r.attesters.enabled, r.attesters.threshold);
  } else if ([r.sourceMessage, r.attestedMessage, r.attestation, r.attesters].some(v => v !== null)) throw Error('CCTP source must not contain a destination claim.');
  if (cctpDirectFingerprint(r) !== r.fingerprint) throw Error('CCTP request fingerprint differs.');
  if (r.network === 'ethereum') {
    const tx = Transaction.from(r.unsignedTransaction), call = cctpDirectEvmCall(r);
    if (tx.signature || tx.type !== 2 || tx.chainId !== 1n || tx.unsignedSerialized !== r.unsignedTransaction || tx.to !== call.to || tx.data !== call.data || tx.value !== 0n || tx.accessList?.length || tx.authorizationList?.length || tx.nonce > 4294967295 || tx.gasLimit < 21000n || tx.gasLimit > 1000000n || !tx.maxFeePerGas || tx.maxFeePerGas <= 0n || tx.maxPriorityFeePerGas === null || tx.maxPriorityFeePerGas > tx.maxFeePerGas || tx.gasLimit * tx.maxFeePerGas > 10000000000000000n) throw Error('Ethereum CCTP transaction differs from exact reviewed action or fee/nonce policy.');
  } else {
    if (!PublicKey.isOnCurve(new PublicKey(r.from).toBytes()) || r.nonceAuthority !== r.from || [r.from, r.auxiliaryPublicKey, cctpCanonicalAta(r.from), C.solanaUsdc, C.solanaMessenger, C.solanaTransmitter, C.systemProgram].includes(r.nonceAccount) || BigInt(r.maximumRentLamports) > 10000000n || BigInt(r.priorityFeeLamports) > 90000n || r.action === 'burn' && (!r.auxiliaryPublicKey || r.feeRecipientOwner !== null) || receive && (r.auxiliaryPublicKey !== null || !r.feeRecipientOwner)) throw Error('Solana CCTP nonce, auxiliary authority, rent or fee context differs.');
    const v = decodeCctpDirectSolana(r.unsignedTransaction, r.from, r.auxiliaryPublicKey, {account: r.nonceAccount, value: r.nonceValue, authority: r.nonceAuthority});
    if (v.maximumFeeLamports.toString() !== r.maximumFeeLamports || r.unsignedTransaction !== cctpDirectSolanaUnsigned(r)) throw Error('Solana CCTP bytes differ from complete direct durable reconstruction.');
  }
  return r;
}
export const cctpDirectResponseSchema = z.object({version: z.literal(1), kind: z.literal('cctp-direct-response'), network: z.enum(['ethereum', 'solana']), routeId: z.string().uuid(), requestId: z.string().uuid(), deviceId: z.string().uuid(), fingerprint: digest, signedAt: z.string().datetime(), rawSignedTransaction: z.string().max(16384), approvalSignature: z.string().max(132), transactionHash: z.string().max(90)}).strict();
export type CctpDirectResponse = z.infer<typeof cctpDirectResponseSchema>;
export function verifyCctpDirectResponse(input: unknown, request: unknown, wallet: unknown, now = Date.now(), checkExpiry = true) {
  const r = validateCctpDirectRequest(request, now, checkExpiry), w = multiPublicSchema.parse(wallet), s = cctpDirectResponseSchema.parse(input);
  if (s.network !== r.network || s.routeId !== r.routeId || s.requestId !== r.requestId || s.deviceId !== r.deviceId || w.deviceId !== r.deviceId || s.fingerprint !== r.fingerprint || Date.parse(s.signedAt) < Date.parse(r.createdAt) - 60000 || Date.parse(s.signedAt) >= Date.parse(r.expiresAt) || Date.parse(s.signedAt) > now + 60000) throw Error('CCTP response context or signing time differs.');
  if (r.network === 'ethereum') {
    const tx = Transaction.from(s.rawSignedTransaction);
    if (getAddress(r.from) !== getAddress(w.evmAddress) || tx.from !== getAddress(w.evmAddress) || tx.unsignedSerialized !== r.unsignedTransaction || tx.hash !== s.transactionHash || getAddress(verifyMessage(cctpDirectApproval(r), s.approvalSignature)) !== getAddress(w.evmAddress)) throw Error('CCTP Ethereum response changed wallet, bytes or approval.');
  } else {
    const nonce = {account: r.nonceAccount, value: r.nonceValue, authority: r.nonceAuthority}, signed = decodeCctpDirectSolana(s.rawSignedTransaction, r.from, r.auxiliaryPublicKey, nonce, false), unsigned = decodeCctpDirectSolana(r.unsignedTransaction, r.from, r.auxiliaryPublicKey, nonce);
    if (r.from !== w.solanaAddress || !Buffer.from(signed.tx.messageBytes).equals(Buffer.from(unsigned.tx.messageBytes)) || signed.transactionHash !== s.transactionHash || !nacl.sign.detached.verify(new TextEncoder().encode(cctpDirectApproval(r)), bs58.decode(s.approvalSignature), new PublicKey(w.solanaAddress).toBytes())) throw Error('CCTP Solana response changed wallet, bytes or approval.');
  }
  return s;
}
