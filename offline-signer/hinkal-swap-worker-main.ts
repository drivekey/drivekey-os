import {readBoundedPipe} from './bounded-pipe';
import {MAX_HINKAL_SIGN_FRAME, decodeHinkalSigningFrame, encodeHinkalResponse} from './hinkal-swap-codec';
import type {signHinkalSwap} from './hinkal-swap-key-core';

// The entry point chooses this function at build time. No CLI, environment or
// input field can change the worker's signer or trust policy.
export async function runHinkalSwapWorker(sign: typeof signHinkalSwap) {
  if (process.argv.length !== 2) throw Error('Unsupported Hinkal purpose.');
  const frame = await readBoundedPipe(process.stdin, MAX_HINKAL_SIGN_FRAME);
  try {
    const input = decodeHinkalSigningFrame(frame);
    process.stdout.write(encodeHinkalResponse(await sign(input.request, input.vault, input.password, input.fingerprint)));
  } finally { frame.fill(0); }
}
