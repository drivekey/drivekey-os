// Encrypted/public media parsing only. No passphrase or plaintext key input.
import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {usbVaultFrame} from './usb-vault-boundary-codec';
async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== 'lifecycle-v3') throw Error('USB vault profile only.');
  const bytes = await readBoundedPipe(process.stdin, 32768);
  try {process.stdout.write(usbVaultFrame(parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes), 32768)));}
  finally {bytes.fill(0);}
}
main().catch(() => {process.stderr.write('USB vault input rejected.'); process.exitCode = 1;});
