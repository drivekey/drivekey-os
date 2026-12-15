import {readBoundedPipe} from './bounded-pipe';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {encodeHinkalViewingRequest, encodeHinkalViewingResponse} from './hinkal-viewing-codec';
async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported viewing-export purpose.');
  const input = await readBoundedPipe(process.stdin, 8192);
  try {
    const parsed = parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(input), 8192);
    process.stdout.write(parsed && typeof parsed === 'object' && 'kind' in parsed && parsed.kind === 'drivekey-hinkal-viewing-access'
      ? encodeHinkalViewingResponse(parsed) : encodeHinkalViewingRequest(parsed));
  } finally {input.fill(0);}
}
main().catch(() => {process.stderr.write('Hinkal viewing file rejected.'); process.exitCode = 1;});
