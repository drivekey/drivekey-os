// Public media parser has no secret input, vault unlock or file/network access.
import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {encodeCctpDirectRequestFrame, encodeCctpDirectAuxiliaryRequestFrame} from './cctp-direct-boundary-codec';
async function main() {
  if (process.argv.length !== 2) throw Error('Fixed CCTP public purpose only.');
  const bytes = await readBoundedPipe(process.stdin, 32768);
  try {const value = parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes), 32768); if (value && typeof value === 'object' && 'kind' in value && value.kind === 'cctp-direct-auxiliary-request') process.stdout.write(encodeCctpDirectAuxiliaryRequestFrame(value)); else process.stdout.write(encodeCctpDirectRequestFrame(value));} finally {bytes.fill(0);}
}
main().catch(() => {process.stderr.write('CCTP public input rejected.'); process.exitCode = 1;});
