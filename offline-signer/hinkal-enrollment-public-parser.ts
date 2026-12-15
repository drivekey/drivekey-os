import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {encodeHinkalEnrollmentRequest, encodeHinkalAccount} from './hinkal-enrollment-codec';
import {encodeVaultFrame} from './encrypted-vault-codec';

async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported enrollment purpose.');
  const input = await readBoundedPipe(process.stdin, 4096);
  try {
    const value = parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(input), 4096);
    const kind = value && typeof value === 'object' && 'kind' in value ? value.kind : undefined;
    process.stdout.write(kind === 'drivekey-hinkal-account' ? encodeHinkalAccount(value) :
      kind === 'drivekey-multi-vault' ? encodeVaultFrame(value) : encodeHinkalEnrollmentRequest(value));
  } finally { input.fill(0); }
}
main().catch(() => { process.stderr.write('Hinkal enrollment file rejected.'); process.exitCode = 1; });
