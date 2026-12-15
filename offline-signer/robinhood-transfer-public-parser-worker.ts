// One public-file parser per process. No paths, passwords or key access.
import {parseStrictPublicJson} from '../core/strict-public-json';
import {validateRhTransfer, RhTransferRefusal} from '../core/robinhood-transfer-protocol';
import {encodeRhTransferRequestFrame, encodeRhTransferRefusalFrame} from './robinhood-transfer-boundary-codec';
import {readBoundedPipe} from './bounded-pipe';
async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported purpose.');
  const bytes = await readBoundedPipe(process.stdin, 32768), value = parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes), 32768);
  let frame: Buffer;
  // Expired requests remain inspectable; the key core always checks expiry.
  try {frame = encodeRhTransferRequestFrame(validateRhTransfer(value, Date.now(), false));}
  // A refusal from the closed list leaves as its index only; every other failure stays a plain rejection.
  catch (error) {if (!(error instanceof RhTransferRefusal)) throw error; frame = encodeRhTransferRefusalFrame(error.reason);}
  process.stdout.write(frame);
}
main().catch(() => {process.stderr.write('Public Robinhood transfer input rejected.'); process.exitCode = 1;});
