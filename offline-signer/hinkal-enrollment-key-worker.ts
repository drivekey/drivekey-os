import {readBoundedPipe} from './bounded-pipe';
import {decodeHinkalEnrollmentCommand, encodeHinkalAccount, HINKAL_ENROLLMENT_SIGN_LIMIT} from './hinkal-enrollment-codec';
import {enrollHinkalAccount} from './hinkal-enrollment-key-core';

async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported enrollment purpose.');
  const frame = await readBoundedPipe(process.stdin, HINKAL_ENROLLMENT_SIGN_LIMIT);
  try {
    const input = decodeHinkalEnrollmentCommand(frame);
    process.stdout.write(encodeHinkalAccount(await enrollHinkalAccount(input.request, input.vault, input.password, input.fingerprint)));
  } finally { frame.fill(0); }
}
main().catch(() => { process.stderr.write('Hinkal enrollment rejected.'); process.exitCode = 1; });
