// OFFLINE KEY PROCESS ONLY. Signs one fixed enrollment message, never a transaction.
import {getAddress} from 'ethers';
import {customerEnrollmentRequestSha256, customerEnrollmentWalletSha256, customerEnrollmentSigningMessage,
  validateCustomerEnrollmentRequest, verifyCustomerEnrollmentApproval} from '../core/customer-enrollment';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {decodeCustomerEnrollmentCommand, encodeCustomerEnrollmentApproval} from './customer-enrollment-codec';

export async function signCustomerEnrollmentFrame(frame: Buffer) {
  let solSecret: Uint8Array | undefined;
  let input: ReturnType<typeof decodeCustomerEnrollmentCommand> | undefined;
  try {
    input = decodeCustomerEnrollmentCommand(frame);
    const c = input, request = validateCustomerEnrollmentRequest(c.request), vault = multiVaultSchema.parse(c.vault);
    const check = () => {
      validateCustomerEnrollmentRequest(request);
      if (customerEnrollmentRequestSha256(request) !== c.requestSha256 ||
          customerEnrollmentWalletSha256(vault.public) !== c.walletSha256)
        throw Error('Customer enrollment differs from the reviewed request or wallet.');
      // Independently enforce expected-wallet and time checks before unlock.
      customerEnrollmentSigningMessage(request, vault.public, new Date().toISOString());
    };
    check();
    const keys = await unlockMultiVault(vault, c.password);
    const storage = Object.getOwnPropertyDescriptor(keys.sol, '_keypair')?.value;
    const retained = storage && Object.getOwnPropertyDescriptor(storage, 'secretKey')?.value;
    if (!(retained instanceof Uint8Array) || retained.byteLength !== 64) throw Error('Unsupported decrypted key storage.');
    solSecret = retained; check();
    if (getAddress(keys.evm.address) !== getAddress(vault.public.evmAddress)) throw Error('Customer enrollment key differs.');
    const approvedAt = new Date().toISOString();
    const signature = await keys.evm.signMessage(customerEnrollmentSigningMessage(request, vault.public, approvedAt));
    check();
    const approval = {kind: 'drivekey-customer-enrollment-approval' as const, version: 1 as const,
      requestSha256: c.requestSha256, installationId: request.installationId, wallet: vault.public, approvedAt, signature};
    verifyCustomerEnrollmentApproval(request, approval, {pending: {state: 'pending', installationId: request.installationId,
      requestId: request.requestId, nonce: request.nonce, requestSha256: c.requestSha256, release: request.release}});
    return encodeCustomerEnrollmentApproval(approval);
  } finally {if (input) input.password = ''; solSecret?.fill(0); frame.fill(0);}
}
