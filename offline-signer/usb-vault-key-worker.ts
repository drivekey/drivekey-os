import {readBoundedPipe} from './bounded-pipe';
import {runUsbVaultFrame} from './usb-vault-key-core';
import {USB_VAULT_MAX_COMMAND} from './usb-vault-boundary-codec';
async function main() {
  if (process.argv.length !== 2) throw Error('Unexpected USB vault arguments.');
  const bytes = await readBoundedPipe(process.stdin, USB_VAULT_MAX_COMMAND);
  try {process.stdout.write(await runUsbVaultFrame(bytes));} finally {bytes.fill(0);}
}
main().catch(() => {process.stderr.write('USB vault operation rejected.'); process.exitCode = 1;});
