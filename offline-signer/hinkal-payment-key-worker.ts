import {runHinkalPaymentWorker} from './hinkal-payment-worker-main';
import {signHinkalPayment} from './hinkal-payment-key-core';
runHinkalPaymentWorker(signHinkalPayment).catch(() => { process.stderr.write('Hinkal payment signing rejected.'); process.exitCode = 1; });
