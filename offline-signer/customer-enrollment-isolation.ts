import {runSandbox} from './sandbox-process';
import {CUSTOMER_ENROLLMENT_MAX_BYTES, customerEnrollmentRequestSchema, customerEnrollmentRequestSha256,
  customerEnrollmentWalletSha256, verifyCustomerEnrollmentApproval} from '../core/customer-enrollment';
import {multiVaultSchema} from './multi-vault-format';
import {CUSTOMER_REQUEST_FRAME_LIMIT, CUSTOMER_APPROVAL_FRAME_LIMIT, CUSTOMER_COMMAND_FRAME_LIMIT,
  decodeCustomerEnrollmentRequest, decodeCustomerEnrollmentApproval, encodeCustomerEnrollmentCommand} from './customer-enrollment-codec';
const node = '/opt/drivekey/node/bin/node';
const parser = '/opt/drivekey/drivekey-customer-enrollment-public-parser.cjs';
const worker = '/opt/drivekey/drivekey-customer-enrollment-key-worker.cjs';
export async function parseCustomerEnrollmentRequestBytes(bytes: Buffer) {
  const result = await runSandbox({node, program: parser, args: [], inputLimit: CUSTOMER_ENROLLMENT_MAX_BYTES,
    outputLimit: CUSTOMER_REQUEST_FRAME_LIMIT, timeoutMs: 20000, heapMb: 128}, bytes);
  try {return decodeCustomerEnrollmentRequest(result);} finally {result.fill(0);}
}
export async function approveIsolatedCustomerEnrollment(request: unknown, vault: unknown, requestSha256: string, walletSha256: string, password: string) {
  const r = customerEnrollmentRequestSchema.parse(request), v = multiVaultSchema.parse(vault);
  if (customerEnrollmentRequestSha256(r) !== requestSha256 || customerEnrollmentWalletSha256(v.public) !== walletSha256)
    throw Error('Customer worker inputs differ from the reviewed request and wallet.');
  const frame = encodeCustomerEnrollmentCommand(r, v, requestSha256, walletSha256, password);
  try {
    const output = await runSandbox({node, program: worker, args: [], inputLimit: CUSTOMER_COMMAND_FRAME_LIMIT,
      outputLimit: CUSTOMER_APPROVAL_FRAME_LIMIT, timeoutMs: 90000, heapMb: 256}, frame);
    try {
      const approval = decodeCustomerEnrollmentApproval(output);
      if (approval.requestSha256 !== requestSha256 || customerEnrollmentWalletSha256(approval.wallet) !== walletSha256)
        throw Error('Customer worker output differs from the reviewed request and wallet.');
      verifyCustomerEnrollmentApproval(r, approval, {pending: {state: 'pending', installationId: r.installationId,
        requestId: r.requestId, nonce: r.nonce, requestSha256: customerEnrollmentRequestSha256(r), release: r.release}});
      return approval;
    } finally {output.fill(0);}
  } finally {frame.fill(0);}
}
