import {runHinkalWithdrawalWorker} from './hinkal-withdrawal-worker-main';
import {signHinkalWithdrawal} from './hinkal-withdrawal-key-core';
runHinkalWithdrawalWorker(signHinkalWithdrawal).catch(()=>{process.stderr.write('Hinkal withdrawal signing rejected.');process.exitCode=1;});
