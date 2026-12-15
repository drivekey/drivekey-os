// Key-process primitive only. Call only inside a one-shot isolated worker;
// public request parsing, media and network access belong outside that process.
import {z} from 'zod';
import {getAddress, Transaction} from 'ethers';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import {validateCctpDirectRequest, cctpDirectApproval, verifyCctpDirectResponse, type CctpDirectResponse} from '../core/cctp-direct-protocol';
import {decodeCctpDirectSolana, signCctpDirectSolana} from '../core/cctp-direct-solana-wire';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {withCctpDirectAuxiliary, cctpDirectRetainedSecret} from './cctp-direct-auxiliary';
const approvalSchema = z.object({fingerprint: z.string().regex(/^0x[0-9a-f]{64}$/), consent: z.literal(true)}).strict();
export async function signCctpDirectRequest(inputVault: unknown, password: string, request: unknown, approval: unknown) {
  const a = approvalSchema.parse(approval), vault = multiVaultSchema.parse(inputVault), r = validateCctpDirectRequest(request);
  if (r.fingerprint !== a.fingerprint || r.deviceId !== vault.public.deviceId || (r.network === 'ethereum' ? getAddress(r.from) !== getAddress(vault.public.evmAddress) : r.from !== vault.public.solanaAddress)) throw Error('CCTP approval or wallet identity differs before unlock.');
  const response = (rawSignedTransaction: string, approvalSignature: string, transactionHash: string): CctpDirectResponse => ({version: 1, kind: 'cctp-direct-response', network: r.network, routeId: r.routeId, requestId: r.requestId, deviceId: r.deviceId, fingerprint: r.fingerprint, signedAt: new Date().toISOString(), rawSignedTransaction, approvalSignature, transactionHash});
  let result: CctpDirectResponse;
  if (r.network === 'solana' && r.action === 'burn') {
    result = await withCctpDirectAuxiliary(vault, password, {requestId: r.requestId, deviceId: r.deviceId, from: r.from}, async (aux, source) => {
      if (aux.publicKey.toBase58() !== r.auxiliaryPublicKey || source.publicKey.toBase58() !== r.from) throw Error('Reviewed CCTP event signer is not the exact request-derived account.');
      validateCctpDirectRequest(r); const nonce = {account: r.nonceAccount, value: r.nonceValue, authority: r.nonceAuthority}, raw = signCctpDirectSolana(r.unsignedTransaction, r.from, r.auxiliaryPublicKey, nonce, cctpDirectRetainedSecret(source), cctpDirectRetainedSecret(aux));
      return response(raw, bs58.encode(nacl.sign.detached(new TextEncoder().encode(cctpDirectApproval(r)), cctpDirectRetainedSecret(source))), decodeCctpDirectSolana(raw, r.from, r.auxiliaryPublicKey, nonce, false).transactionHash!);
    });
  } else {
    const keys = await unlockMultiVault(vault, password);
    try {
      validateCctpDirectRequest(r);
      if (keys.evm.address !== vault.public.evmAddress || keys.sol.publicKey.toBase58() !== vault.public.solanaAddress) throw Error('Decrypted CCTP public identity differs.');
      if (r.network === 'ethereum') {const raw = await keys.evm.signTransaction(Transaction.from(r.unsignedTransaction)); result = response(raw, await keys.evm.signMessage(cctpDirectApproval(r)), Transaction.from(raw).hash!);}
      else {const nonce = {account: r.nonceAccount, value: r.nonceValue, authority: r.nonceAuthority}, raw = signCctpDirectSolana(r.unsignedTransaction, r.from, null, nonce, cctpDirectRetainedSecret(keys.sol)); result = response(raw, bs58.encode(nacl.sign.detached(new TextEncoder().encode(cctpDirectApproval(r)), cctpDirectRetainedSecret(keys.sol))), decodeCctpDirectSolana(raw, r.from, null, nonce, false).transactionHash!);}
    } finally {cctpDirectRetainedSecret(keys.sol).fill(0);}
  }
  // Expiry and exact output are checked again after all asynchronous key work.
  validateCctpDirectRequest(r); return verifyCctpDirectResponse(result, r, vault.public);
}
