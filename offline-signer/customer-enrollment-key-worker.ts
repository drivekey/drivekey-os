import {readBoundedPipe} from './bounded-pipe';
import {CUSTOMER_COMMAND_FRAME_LIMIT} from './customer-enrollment-codec';
import {signCustomerEnrollmentFrame} from './customer-enrollment-key-core';
async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported customer enrollment key purpose.');
  const frame = await readBoundedPipe(process.stdin, CUSTOMER_COMMAND_FRAME_LIMIT);
  try {process.stdout.write(await signCustomerEnrollmentFrame(frame));} finally {frame.fill(0);}
}
main().catch(() => {process.stderr.write('Customer enrollment approval rejected.'); process.exitCode = 1;});
