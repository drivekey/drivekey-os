import {readBoundedPipe} from './bounded-pipe';
import {CCTP_DIRECT_MAX_KEY_FRAME} from './cctp-direct-boundary-codec';
import {runCctpDirectKeyFrame} from './cctp-direct-frame-key-core';
async function main() {if (process.argv.length !== 2) throw Error('Fixed CCTP key purpose only.'); const frame = await readBoundedPipe(process.stdin, CCTP_DIRECT_MAX_KEY_FRAME); try {process.stdout.write(await runCctpDirectKeyFrame(frame));} finally {frame.fill(0);}}
main().catch(() => {process.stderr.write('CCTP key operation rejected.'); process.exitCode = 1;});
