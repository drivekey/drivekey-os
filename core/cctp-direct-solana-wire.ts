// Solana TRANSACTION v1, not CCTP legacy V1. Reuses the reviewed pinned Kit8.5
// canonical codec approach. A stored durable nonce is the lifetime token.
import * as kit from '@solana/kit';
import {PublicKey, SYSVAR_RECENT_BLOCKHASHES_PUBKEY} from '@solana/web3.js';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {CCTP_DIRECT as C} from './cctp-direct-constants';
import type {CctpDirectInstruction} from './cctp-direct-instructions';
export type CctpDirectSolanaConfig = {computeUnitLimit: number; loadedAccountsDataSizeLimit: number; priorityFeeLamports: bigint};
export type CctpDirectNonce = {account: string; value: string; authority: string};
export function decodeCctpDirectSolana(encoded: string, from: string, auxiliary: string | null, nonce: CctpDirectNonce, unsigned = true) {
  const signers = auxiliary ? [from, auxiliary] : [from];
  if (new Set(signers).size !== signers.length || signers.some(k => !PublicKey.isOnCurve(new PublicKey(k).toBytes())) || nonce.authority !== from || signers.includes(nonce.account)) throw Error('CCTP nonce or signing authority differs.');
  const raw = Buffer.from(encoded, 'base64'); if (raw.length > 4096 || !raw.length || raw.toString('base64') !== encoded) throw Error('Invalid direct CCTP v1 packet.');
  const tx = kit.getTransactionDecoder().decode(raw), message: any = kit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (message.version !== 1 || !Buffer.from(kit.getTransactionEncoder().encode(tx)).equals(raw) || !Buffer.from(kit.getCompiledTransactionMessageEncoder().encode(message)).equals(Buffer.from(tx.messageBytes))) throw Error('Noncanonical direct CCTP v1 packet.');
  const keys: string[] = message.staticAccounts, h = message.header;
  if (keys.length < 4 || keys.length > 64 || message.numStaticAccounts !== keys.length || new Set(keys).size !== keys.length || signers.some((s, i) => keys[i] !== s) || h.numSignerAccounts !== signers.length || h.numReadonlySignerAccounts !== 0 || h.numReadonlyNonSignerAccounts > keys.length - signers.length || Object.keys(tx.signatures).length !== signers.length || Object.keys(tx.signatures).some(k => !signers.includes(k)) || message.numInstructions !== 2 || message.instructionHeaders.length !== 2 || message.instructionPayloads.length !== 2 || message.lifetimeToken !== nonce.value) throw Error('Unreviewed CCTP signer, instruction or durable lifetime.');
  if (![12, 15].includes(message.configMask) || message.configValues.length !== (message.configMask === 12 ? 2 : 3)) throw Error('Missing direct CCTP signed resource bounds.');
  const values = [...message.configValues], priority = message.configMask === 15 ? values.shift() : {kind: 'u64', value: 0n}, units = values.shift(), loaded = values.shift();
  if (priority.kind !== 'u64' || units.kind !== 'u32' || loaded.kind !== 'u32' || BigInt(priority.value) < 0n || BigInt(priority.value) > 90000n || units.value < 1 || units.value > 1400000 || loaded.value < 32768 || loaded.value > 16777216) throw Error('Direct CCTP resource or fee cap exceeded.');
  for (const address of signers) {const signature = tx.signatures[address as kit.Address]; if (unsigned ? signature !== null : !signature || signature.length !== 64 || !nacl.sign.detached.verify(Buffer.from(tx.messageBytes), signature, new PublicKey(address).toBytes())) throw Error('Direct CCTP signature differs from exact reviewed signer.');}
  const instructions: CctpDirectInstruction[] = message.instructionHeaders.map((header: any, i: number) => {
    const p = message.instructionPayloads[i];
    if (!Number.isInteger(header.programAccountIndex) || header.programAccountIndex < signers.length || header.programAccountIndex >= keys.length || header.numInstructionAccounts !== p.instructionAccountIndices.length || header.numInstructionDataBytes !== p.instructionData.length || p.instructionAccountIndices.some((n: number) => !Number.isInteger(n) || n < 0 || n >= keys.length)) throw Error('Direct CCTP instruction indices differ.');
    return {program: keys[header.programAccountIndex], accounts: Array.from(p.instructionAccountIndices, (n: any) => ({address: keys[n], signer: n < signers.length, writable: n < keys.length - h.numReadonlyNonSignerAccounts})), data: Buffer.from(p.instructionData)};
  });
  const advance = instructions[0];
  if (advance.program !== C.systemProgram || advance.data.toString('hex') !== '04000000' || advance.accounts.length !== 3 || advance.accounts[0].address !== nonce.account || !advance.accounts[0].writable || advance.accounts[0].signer || advance.accounts[1].address !== SYSVAR_RECENT_BLOCKHASHES_PUBKEY.toBase58() || advance.accounts[1].writable || advance.accounts[1].signer || advance.accounts[2].address !== from || !advance.accounts[2].signer) throw Error('Exact AdvanceNonceAccount must be first and wallet-authorized.');
  return {raw, tx, message, keys, instructions, signers, config: {computeUnitLimit: units.value as number, loadedAccountsDataSizeLimit: loaded.value as number, priorityFeeLamports: BigInt(priority.value)}, maximumFeeLamports: BigInt(signers.length * 5000) + BigInt(priority.value), transactionHash: unsigned ? null : bs58.encode(tx.signatures[from as kit.Address]!)};
}
export function encodeCctpDirectSolana(from: string, auxiliary: string | null, nonce: CctpDirectNonce, instruction: CctpDirectInstruction, config: CctpDirectSolanaConfig) {
  let message: any = kit.createTransactionMessage({version: 1}); message = kit.setTransactionMessageFeePayer(kit.address(from), message);
  message = kit.setTransactionMessageLifetimeUsingDurableNonce({nonce: nonce.value as any, nonceAccountAddress: kit.address(nonce.account), nonceAuthorityAddress: kit.address(nonce.authority)}, message);
  message = kit.setTransactionMessageConfig(config, message);
  message = kit.appendTransactionMessageInstruction({programAddress: kit.address(instruction.program), accounts: instruction.accounts.map(a => ({address: kit.address(a.address), role: ((a.signer ? 2 : 0) + (a.writable ? 1 : 0)) as kit.AccountRole})), data: instruction.data}, message);
  const tx = kit.compileTransaction(message), encoded = Buffer.from(kit.getTransactionEncoder().encode(tx)).toString('base64'), v = decodeCctpDirectSolana(encoded, from, auxiliary, nonce);
  if (v.config.computeUnitLimit !== config.computeUnitLimit || v.config.loadedAccountsDataSizeLimit !== config.loadedAccountsDataSizeLimit || v.config.priorityFeeLamports !== config.priorityFeeLamports) throw Error('Direct CCTP encoder changed resource limits.'); return encoded;
}
/** Key-process primitive only; the strict request validator must run first. */
export function signCctpDirectSolana(encoded: string, from: string, auxiliary: string | null, nonce: CctpDirectNonce, sourceSecret: Uint8Array, auxiliarySecret?: Uint8Array) {
  const v = decodeCctpDirectSolana(encoded, from, auxiliary, nonce), signatures: Record<string, Uint8Array> = {[from]: nacl.sign.detached(Buffer.from(v.tx.messageBytes), sourceSecret)};
  if (auxiliary) {if (!auxiliarySecret) throw Error('Missing derived CCTP event signer.'); signatures[auxiliary] = nacl.sign.detached(Buffer.from(v.tx.messageBytes), auxiliarySecret);} else if (auxiliarySecret) throw Error('Unexpected CCTP auxiliary signer.');
  const result = Buffer.from(kit.getTransactionEncoder().encode({...v.tx, signatures} as any)).toString('base64'); decodeCctpDirectSolana(result, from, auxiliary, nonce, false); return result;
}
