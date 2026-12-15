import {z} from 'zod';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists, readBoundedExchangeBytes, writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {parseUsbVault} from './usb-vault-isolation';
import {createUsbVerifiedBackupGuard} from './usb-backup-guard';
import {customerEnrollmentRequestSha256, customerEnrollmentWalletSha256,
  customerEnrollmentSigningMessage, validateCustomerEnrollmentRequest} from '../core/customer-enrollment';
import {parseCustomerEnrollmentRequestBytes, approveIsolatedCustomerEnrollment} from './customer-enrollment-isolation';

export const CUSTOMER_ENROLLMENT_FILES = Object.freeze({request: 'customer-enrollment-request.json', approval: 'customer-enrollment-approval.json'});
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const customerEnrollmentCommandSchema = z.discriminatedUnion('action', [
  z.object({scope: z.literal('customer-enrollment'), action: z.literal('inspect')}).strict(),
  z.object({scope: z.literal('customer-enrollment'), action: z.literal('approve'),
    requestSha256: hash, walletSha256: hash, consent: z.literal(true), password: z.string().max(256)}).strict(),
]);
export async function customerEnrollmentOfflineAction(input: unknown, directory: string) {
  const command = customerEnrollmentCommandSchema.parse(input);
  try {
    await assertOfflineEnvironment();
    const requestBytes = await readBoundedExchangeBytes(directory, CUSTOMER_ENROLLMENT_FILES.request);
    const vaultBytes = await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json');
    const request = validateCustomerEnrollmentRequest(await parseCustomerEnrollmentRequestBytes(requestBytes));
    const vault = await parseUsbVault(vaultBytes);
    const requestSha256 = customerEnrollmentRequestSha256(request), walletSha256 = customerEnrollmentWalletSha256(vault.public);
    customerEnrollmentSigningMessage(request, vault.public, new Date().toISOString());
    const unchanged = async () => {
      await assertOfflineEnvironment(); validateCustomerEnrollmentRequest(request);
      if (!requestBytes.equals(await readBoundedExchangeBytes(directory, CUSTOMER_ENROLLMENT_FILES.request)) ||
          !vaultBytes.equals(await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json')))
        throw Error('Customer enrollment request or wallet changed.');
    };
    await unchanged();
    if (command.action === 'inspect') return {inspection: {canApprove: true, canSignTransaction: false,
      review: {kind: 'customer-enrollment-review', requestSha256, walletSha256, request, wallet: vault.public,
        transactionAuthorized: false, financialAdmission: false}}};
    if (command.requestSha256 !== requestSha256 || command.walletSha256 !== walletSha256)
      throw Error('Customer enrollment differs from the exact reviewed request and wallet.');
    if (await exchangeEntryExists(directory, CUSTOMER_ENROLLMENT_FILES.approval))
      throw Error('Existing customer approval retained. No second signature or overwrite.');
    const guard = createUsbVerifiedBackupGuard(directory, command.password);
    await guard(vaultBytes); await unchanged();
    const approval = await approveIsolatedCustomerEnrollment(request, vault, requestSha256, walletSha256, command.password);
    await unchanged(); await guard(vaultBytes); await unchanged();
    await writeBoundedExchangeBytesNoReplace(directory, CUSTOMER_ENROLLMENT_FILES.approval,
      Buffer.from(JSON.stringify(approval, null, 2) + '\n'));
    return {requestSha256, walletSha256, transactionAuthorized: false, financialAdmission: false,
      message: 'Customer pairing approval exported. Import it in the matching Windows installation. No transaction or token allowance was signed.'};
  } finally {if (command.action === 'approve') command.password = '';}
}
