import {readBoundedPipe} from './bounded-pipe';
import {parseCustomerEnrollmentPublicFile, CUSTOMER_ENROLLMENT_MAX_BYTES} from '../core/customer-enrollment';
import {encodeCustomerEnrollmentRequest, encodeCustomerEnrollmentApproval} from './customer-enrollment-codec';
async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported customer enrollment parser purpose.');
  const bytes = await readBoundedPipe(process.stdin, CUSTOMER_ENROLLMENT_MAX_BYTES);
  try {
    const value = parseCustomerEnrollmentPublicFile(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes));
    process.stdout.write(value.kind === 'drivekey-customer-enrollment-request' ?
      encodeCustomerEnrollmentRequest(value) : encodeCustomerEnrollmentApproval(value));
  } finally {bytes.fill(0);}
}
main().catch(() => {process.stderr.write('Customer enrollment public file rejected.'); process.exitCode = 1;});
