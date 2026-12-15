import {runSandbox} from './sandbox-process';
import {decodeHinkalSwapRequest, encodeHinkalSigningFrame, decodeHinkalResponse,
  MAX_HINKAL_REQUEST_FRAME, MAX_HINKAL_SIGN_FRAME, MAX_HINKAL_RESPONSE_FRAME} from './hinkal-swap-codec';

export async function parseIsolatedHinkalSwap(node: string, parser: string, input: Buffer) {
  const output = await runSandbox({node, program: parser, args: [], inputLimit: 32768,
    outputLimit: MAX_HINKAL_REQUEST_FRAME, timeoutMs: 20000, heapMb: 128}, input);
  try { return decodeHinkalSwapRequest(output); } finally { output.fill(0); }
}

// Decoding is not signature verification. Callers must verify the returned
// signature against the approved request and independently enrolled public key.
export async function signIsolatedHinkalSwap(node: string, worker: string, request: unknown,
  vault: unknown, fingerprint: string, password: string) {
  const input = encodeHinkalSigningFrame(request, vault, fingerprint, password);
  try {
    const output = await runSandbox({node, program: worker, args: [], inputLimit: MAX_HINKAL_SIGN_FRAME,
      outputLimit: MAX_HINKAL_RESPONSE_FRAME, timeoutMs: 90000, heapMb: 256}, input);
    try { return decodeHinkalResponse(output); } finally { output.fill(0); }
  } finally { input.fill(0); }
}
