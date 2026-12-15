import {readBoundedPipe} from './bounded-pipe';
import {MAX_RH_TRANSFER_SIGN_FRAME} from './robinhood-transfer-boundary-codec';
import {signRhTransferFrame} from './robinhood-transfer-key-core';
async function main() {if (process.argv.length !== 2) throw Error('Unsupported purpose.'); const frame = await readBoundedPipe(process.stdin, MAX_RH_TRANSFER_SIGN_FRAME); try {process.stdout.write(await signRhTransferFrame(frame));} finally {frame.fill(0);}}
main().catch(() => {process.stderr.write('Robinhood transfer signing rejected.'); process.exitCode = 1;});
