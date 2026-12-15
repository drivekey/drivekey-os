import {readBoundedPipe} from './bounded-pipe';
import {MAX_HINKAL_SIGN_FRAME} from './hinkal-swap-codec';
import {decodeHinkalPaymentSigningFrame, encodeHinkalPaymentResponse} from './hinkal-payment-codec';
import type {signHinkalPayment} from './hinkal-payment-key-core';

export async function runHinkalPaymentWorker(sign: typeof signHinkalPayment) {
  if (process.argv.length !== 2) throw Error('Unsupported Hinkal payment purpose.');
  const frame = await readBoundedPipe(process.stdin, MAX_HINKAL_SIGN_FRAME);
  try {
    const input = decodeHinkalPaymentSigningFrame(frame);
    process.stdout.write(encodeHinkalPaymentResponse(await sign(input.request, input.vault, input.password, input.fingerprint)));
  } finally { frame.fill(0); }
}
