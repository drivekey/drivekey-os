import {readBoundedPipe} from './bounded-pipe';
import {decodeHinkalViewingCommand, encodeHinkalViewingResponse, HINKAL_VIEW_COMMAND_LIMIT} from './hinkal-viewing-codec';
import {exportHinkalViewingAccess} from './hinkal-viewing-key-core';
async function main() {
  if (process.argv.length !== 2) throw Error('Unsupported viewing-export purpose.');
  const frame = await readBoundedPipe(process.stdin, HINKAL_VIEW_COMMAND_LIMIT);
  try {
    const input = decodeHinkalViewingCommand(frame);
    process.stdout.write(encodeHinkalViewingResponse(await exportHinkalViewingAccess(input.request, input.account, input.vault,
      input.walletPassword, input.viewingPassword, input.fingerprint)));
  } finally {frame.fill(0);}
}
main().catch(() => {process.stderr.write('Hinkal viewing export rejected.'); process.exitCode = 1;});
