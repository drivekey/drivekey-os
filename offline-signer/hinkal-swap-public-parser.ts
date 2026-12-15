import {readBoundedPipe} from './bounded-pipe';
import {encodeHinkalSwapRequest} from './hinkal-swap-codec';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {parseHinkalSwapRequestV2} from '../core/hinkal-swap-protocol';

async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported Hinkal purpose.');
  const input = await readBoundedPipe(process.stdin, 32768);
  try {
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(input);
    process.stdout.write(encodeHinkalSwapRequest(parseHinkalSwapRequestV2(parseStrictPublicJson(text, 32768))));
  } finally { input.fill(0); }
}
main().catch(() => { process.stderr.write('Hinkal request rejected.'); process.exitCode = 1; });
