// Reuses reviewed Windows cctp-v2.ts offsets/binding/quorum rules. This profile
// is exact 376-byte no-hook Standard CCTP only, including valid zero expiry.
import {getAddress, keccak256, recoverAddress, Signature, ZeroAddress} from 'ethers';
import {PublicKey} from '@solana/web3.js';
import {CCTP_DIRECT as C} from './cctp-direct-constants';
const mutable = [[12, 44], [144, 148], [312, 344], [344, 376]] as const;
export const cctpHex = (bytes: Uint8Array) => '0x' + Buffer.from(bytes).toString('hex');
export function cctpEvm32(address: string) {const a = getAddress(address); if (a === ZeroAddress) throw Error('Zero CCTP account.'); return '0x' + '00'.repeat(12) + a.slice(2).toLowerCase();}
export const cctpSol32 = (address: string) => cctpHex(new PublicKey(address).toBytes());
export function cctpEvmAddress(bytes: string) {if (!/^0x0{24}[0-9a-f]{40}$/.test(bytes)) throw Error('Noncanonical padded EVM address.'); const a = getAddress('0x' + bytes.slice(-40)); if (a === ZeroAddress) throw Error('Zero CCTP account.'); return a;}
export const cctpSolAddress = (bytes: string) => {if (!/^0x[0-9a-f]{64}$/.test(bytes) || BigInt(bytes) === 0n) throw Error('Invalid CCTP Solana account.'); return new PublicKey(Buffer.from(bytes.slice(2), 'hex')).toBase58();};
function bytes(input: string) {if (!/^0x[0-9a-f]{752}$/.test(input)) throw Error('Direct Standard CCTP message must be exactly 376 canonical bytes without a hook.'); return Buffer.from(input.slice(2), 'hex');}
const uint = (b: Uint8Array) => BigInt(cctpHex(b));
export function parseCctpDirectMessage(input: string) {
  const b = bytes(input), sourceDomain = b.readUInt32BE(4), destinationDomain = b.readUInt32BE(8);
  const nonce = cctpHex(b.subarray(12, 44)), sender = cctpHex(b.subarray(44, 76)), recipient = cctpHex(b.subarray(76, 108));
  const destinationCaller = cctpHex(b.subarray(108, 140)), minimumFinality = b.readUInt32BE(140), executedFinality = b.readUInt32BE(144);
  const burnToken = cctpHex(b.subarray(152, 184)), mintRecipient = cctpHex(b.subarray(184, 216)), amount = uint(b.subarray(216, 248));
  const messageSender = cctpHex(b.subarray(248, 280)), maxFee = uint(b.subarray(280, 312)), feeExecuted = uint(b.subarray(312, 344)), expirationBlock = uint(b.subarray(344, 376));
  if (b.readUInt32BE(0) !== 1 || b.readUInt32BE(148) !== 1 || !((sourceDomain === 0 && destinationDomain === 5) || (sourceDomain === 5 && destinationDomain === 0)) || minimumFinality !== 2000 || ![0, 2000].includes(executedFinality) || destinationCaller !== C.zero32 || amount < 1n || amount > 2n ** 64n - 1n || maxFee !== 0n || feeExecuted !== 0n) throw Error('Unsupported direct Standard CCTP domain, finality, caller, amount or fee.');
  const source = sourceDomain === 0;
  if (sender !== (source ? cctpEvm32(C.ethereumMessenger) : cctpSol32(C.solanaMessenger)) || recipient !== (source ? cctpSol32(C.solanaMessenger) : cctpEvm32(C.ethereumMessenger)) || burnToken !== (source ? cctpEvm32(C.ethereumUsdc) : cctpSol32(C.solanaUsdc))) throw Error('Wrong direct Circle messenger or canonical USDC identity.');
  if (source) {cctpEvmAddress(messageSender); cctpSolAddress(mintRecipient);} else {cctpSolAddress(messageSender); cctpEvmAddress(mintRecipient);}
  if (BigInt(nonce) === 0n ? executedFinality !== 0 || expirationBlock !== 0n : executedFinality !== 2000) throw Error('Mixed source/attested CCTP lifecycle fields.');
  return {message: input, messageHash: keccak256(input), sourceDomain: sourceDomain as 0 | 5, destinationDomain: destinationDomain as 0 | 5, nonce, sender, recipient, destinationCaller, minimumFinality, executedFinality, burnToken, mintRecipient, amount: amount.toString(), messageSender, maxFee: '0', feeExecuted: '0', expirationBlock: expirationBlock.toString(), hookData: '0x'};
}
export function assertCctpDirectExpiry(expirationBlock: string, currentDestinationBlock: bigint) {
  if (!/^(0|[1-9][0-9]{0,77})$/.test(expirationBlock) || currentDestinationBlock < 0n || (BigInt(expirationBlock) !== 0n && BigInt(expirationBlock) <= currentDestinationBlock)) throw Error('CCTP destination message expired or block context is invalid.');
}
export function bindCctpDirectAttestedMessage(source: string, attested: string) {
  const s = parseCctpDirectMessage(source), a = parseCctpDirectMessage(attested), before = bytes(source), after = bytes(attested);
  if (BigInt(s.nonce) !== 0n || s.executedFinality !== 0 || BigInt(a.nonce) === 0n || a.executedFinality !== 2000) throw Error('CCTP source/attested lifecycle differs.');
  for (let i = 0; i < before.length; i++) if (!mutable.some(([start, end]) => i >= start && i < end) && before[i] !== after[i]) throw Error('Attested CCTP immutable source bytes changed.');
  return a;
}
export function verifyCctpDirectAttestation(message: string, attestation: string, enabledAttesters: readonly string[], threshold: number) {
  const parsed = parseCctpDirectMessage(message);
  if (parsed.executedFinality !== 2000 || BigInt(parsed.nonce) === 0n || !Number.isInteger(threshold) || threshold < 1 || threshold > 32 || !Array.isArray(enabledAttesters) || enabledAttesters.length < threshold || enabledAttesters.length > 64 || !/^0x(?:[0-9a-f]{130})+$/.test(attestation) || (attestation.length - 2) / 130 !== threshold) throw Error('CCTP attested state, quorum or signature length differs.');
  const allowed = new Set(enabledAttesters.map(a => getAddress(a))); if (allowed.size !== enabledAttesters.length || allowed.has(ZeroAddress)) throw Error('Invalid enabled CCTP attesters.');
  const recovered: string[] = []; let previous = 0n;
  for (let i = 2; i < attestation.length; i += 130) {
    const raw = '0x' + attestation.slice(i, i + 130), v = Number.parseInt(raw.slice(-2), 16); if (![27, 28].includes(v)) throw Error('Noncanonical CCTP recovery id.');
    const address = getAddress(recoverAddress(parsed.messageHash, Signature.from(raw))), numeric = BigInt(address);
    if (!allowed.has(address) || numeric <= previous) throw Error('Unknown, duplicate or unsorted CCTP attester.'); previous = numeric; recovered.push(address);
  }
  return {messageHash: parsed.messageHash, attesters: recovered, threshold, cryptographicallyVerified: true as const};
}
