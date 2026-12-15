import {readBoundedPipe} from './bounded-pipe';
import {encodeHinkalPaymentRequest} from './hinkal-payment-codec';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {parseHinkalPaymentRequestV2} from '../core/hinkal-payment-protocol';

async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported Hinkal payment purpose.');
  const input = await readBoundedPipe(process.stdin, 32768);
  try {
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(input);
    process.stdout.write(encodeHinkalPaymentRequest(parseHinkalPaymentRequestV2(parseStrictPublicJson(text, 32768))));
  } finally { input.fill(0); }
}
main().catch(() => { process.stderr.write('Hinkal payment request rejected.'); process.exitCode = 1; });
