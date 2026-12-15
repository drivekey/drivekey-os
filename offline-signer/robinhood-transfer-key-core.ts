// KEY PROCESS ONLY. Bounded typed input, no media, generic JSON or network API.
import {Transaction, getAddress} from 'ethers';
import {validateRhTransfer, rhTransferApproval, verifyRhTransferResponse} from '../core/robinhood-transfer-protocol';
import {decodeRhTransferSigningFrame, encodeRhTransferResponseFrame} from './robinhood-transfer-boundary-codec';
import {unlockMultiVault} from './multi-vault-primitives';
export async function signRhTransferFrame(frame: Buffer): Promise<Buffer> {
  let retainedSolSecret: Uint8Array | undefined;
  try {
    const {request, vault, fingerprint, password} = decodeRhTransferSigningFrame(frame), r = validateRhTransfer(request);
    if (fingerprint !== r.fingerprint || vault.public.deviceId !== r.deviceId || getAddress(vault.public.evmAddress) !== getAddress(r.from)) throw Error('Transfer changed or belongs to a different vault.');
    // validateRhTransfer independently rebuilt the chain-4663 type-2 transfer from the reviewed fields.
    const transaction = Transaction.from(r.unsignedTransaction), approval = rhTransferApproval(r), keys = await unlockMultiVault(vault, password);
    const storage = Object.getOwnPropertyDescriptor(keys.sol, '_keypair')?.value, secret = storage && Object.getOwnPropertyDescriptor(storage, 'secretKey')?.value;
    if (!(secret instanceof Uint8Array) || secret.byteLength !== 64) throw Error('Unsupported decrypted key storage.'); retainedSolSecret = secret;
    if (getAddress(keys.evm.address) !== getAddress(r.from)) throw Error('Unlocked key differs from reviewed sender.');
    validateRhTransfer(r);
    const rawSignedTransaction = await keys.evm.signTransaction(transaction), approvalSignature = await keys.evm.signMessage(approval);
    const response = verifyRhTransferResponse({version: r.version, requestId: r.requestId, deviceId: r.deviceId, fingerprint: r.fingerprint, signedAt: new Date().toISOString(),
      rawSignedTransaction, approvalSignature, transactionHash: Transaction.from(rawSignedTransaction).hash}, r, vault.public);
    return encodeRhTransferResponseFrame(response);
  } finally {retainedSolSecret?.fill(0); frame.fill(0);}
  // JS strings/copies are not reliably erasable. The one-shot worker exits before media is reread.
}
