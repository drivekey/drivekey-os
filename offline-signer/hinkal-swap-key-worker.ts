import {runHinkalSwapWorker} from './hinkal-swap-worker-main';
import {signHinkalSwap} from './hinkal-swap-key-core';
runHinkalSwapWorker(signHinkalSwap).catch(() => { process.stderr.write('Hinkal signing rejected.'); process.exitCode = 1; });
