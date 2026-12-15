// Account order/discriminators pinned to vendor/circle provenance. Source Rust
// at that commit remains the authority for PDA seeds and receiver CPI accounts.
import {sha256, toUtf8Bytes} from 'ethers';
import {PublicKey} from '@solana/web3.js';
import {getAssociatedTokenAddressSync} from '@solana/spl-token';
import {CCTP_DIRECT as C} from './cctp-direct-constants';
import {cctpEvm32, cctpSol32, parseCctpDirectMessage} from './cctp-direct-message';
export type CctpDirectInstruction = {program: string; accounts: {address: string; signer: boolean; writable: boolean}[]; data: Buffer};
const pda = (program: string, ...seeds: (string | Buffer)[]) => PublicKey.findProgramAddressSync(seeds.map(s => typeof s === 'string' ? Buffer.from(s) : s), new PublicKey(program))[0].toBase58();
const key = (address: string, signer = false, writable = false) => ({address, signer, writable});
export const cctpDiscriminator = (name: string) => Buffer.from(sha256(toUtf8Bytes('global:' + name)).slice(2), 'hex').subarray(0, 8);
export const cctpAccountDiscriminator = (name: string) => Buffer.from(sha256(toUtf8Bytes('account:' + name)).slice(2), 'hex').subarray(0, 8);
export const cctpCanonicalAta = (owner: string) => getAssociatedTokenAddressSync(new PublicKey(C.solanaUsdc), new PublicKey(owner), true).toBase58();
export function cctpDirectPdas(owner?: string, nonce?: string) {
  return {transmitter: pda(C.solanaTransmitter, 'message_transmitter'), messenger: pda(C.solanaMessenger, 'token_messenger'), minter: pda(C.solanaMessenger, 'token_minter'),
    remoteMessenger: pda(C.solanaMessenger, 'remote_token_messenger', '0'), localToken: pda(C.solanaMessenger, 'local_token', new PublicKey(C.solanaUsdc).toBuffer()),
    custody: pda(C.solanaMessenger, 'custody', new PublicKey(C.solanaUsdc).toBuffer()), tokenPair: pda(C.solanaMessenger, 'token_pair', '0', Buffer.from(cctpEvm32(C.ethereumUsdc).slice(2), 'hex')),
    senderAuthority: pda(C.solanaMessenger, 'sender_authority'), receiverAuthority: pda(C.solanaTransmitter, 'message_transmitter_authority', new PublicKey(C.solanaMessenger).toBuffer()),
    transmitterEvent: pda(C.solanaTransmitter, '__event_authority'), messengerEvent: pda(C.solanaMessenger, '__event_authority'),
    denylist: owner ? pda(C.solanaMessenger, 'denylist_account', new PublicKey(owner).toBuffer()) : null,
    usedNonce: nonce ? pda(C.solanaTransmitter, 'used_nonce', Buffer.from(nonce.slice(2), 'hex')) : null};
}
export function cctpDirectBurnInstruction(from: string, auxiliary: string, recipientEvm: string, amount: string): CctpDirectInstruction {
  const p = cctpDirectPdas(from), data = Buffer.alloc(96); cctpDiscriminator('deposit_for_burn').copy(data);
  data.writeBigUInt64LE(BigInt(amount), 8); data.writeUInt32LE(0, 16); Buffer.from(cctpEvm32(recipientEvm).slice(2), 'hex').copy(data, 20);
  data.writeBigUInt64LE(0n, 84); data.writeUInt32LE(2000, 92);
  return {program: C.solanaMessenger, data, accounts: [key(from, true), key(from, true, true), key(p.senderAuthority), key(cctpCanonicalAta(from), false, true), key(p.denylist!), key(p.transmitter, false, true), key(p.messenger), key(p.remoteMessenger), key(p.minter), key(p.localToken, false, true), key(C.solanaUsdc, false, true), key(auxiliary, true, true), key(C.solanaTransmitter), key(C.solanaMessenger), key(C.tokenProgram), key(C.systemProgram), key(p.messengerEvent), key(C.solanaMessenger)]};
}
export function cctpDirectReceiveInstruction(payer: string, recipientOwner: string, feeRecipientOwner: string, message: string, attestation: string): CctpDirectInstruction {
  const m = parseCctpDirectMessage(message), p = cctpDirectPdas(undefined, m.nonce);
  if (m.destinationDomain !== 5 || m.executedFinality !== 2000 || m.mintRecipient !== cctpSol32(cctpCanonicalAta(recipientOwner)) || !/^0x(?:[0-9a-f]{130}){1,32}$/.test(attestation)) throw Error('Wrong direct Solana receive context.');
  const msg = Buffer.from(message.slice(2), 'hex'), att = Buffer.from(attestation.slice(2), 'hex'), data = Buffer.alloc(16 + msg.length + att.length);
  cctpDiscriminator('receive_message').copy(data); data.writeUInt32LE(msg.length, 8); msg.copy(data, 12); data.writeUInt32LE(att.length, 12 + msg.length); att.copy(data, 16 + msg.length);
  return {program: C.solanaTransmitter, data, accounts: [key(payer, true, true), key(payer, true), key(p.receiverAuthority), key(p.transmitter), key(p.usedNonce!, false, true), key(C.solanaMessenger), key(C.systemProgram), key(p.transmitterEvent), key(C.solanaTransmitter),
    // Remaining receiver accounts exclude authority_pda: the transmitter adds it
    // as a PDA signer when it invokes the receiver itself.
    key(p.messenger), key(p.remoteMessenger), key(p.minter), key(p.localToken, false, true), key(p.tokenPair), key(cctpCanonicalAta(feeRecipientOwner), false, true), key(cctpCanonicalAta(recipientOwner), false, true), key(p.custody, false, true), key(C.tokenProgram), key(p.messengerEvent), key(C.solanaMessenger)]};
}
