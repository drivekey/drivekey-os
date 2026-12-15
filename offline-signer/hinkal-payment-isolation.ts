import {runSandbox} from './sandbox-process';
import {decodeHinkalPaymentRequest, encodeHinkalPaymentSigningFrame, decodeHinkalPaymentResponse} from './hinkal-payment-codec';
import {MAX_HINKAL_REQUEST_FRAME, MAX_HINKAL_SIGN_FRAME, MAX_HINKAL_RESPONSE_FRAME} from './hinkal-swap-codec';
import {verifyHinkalPaymentResponse} from '../core/hinkal-payment-response';

export async function parseIsolatedHinkalPayment(node: string, parser: string, input: Buffer) {
  const output = await runSandbox({node, program: parser, args: [], inputLimit: 32768,
    outputLimit: MAX_HINKAL_REQUEST_FRAME, timeoutMs: 20000, heapMb: 128}, input);
  try { return decodeHinkalPaymentRequest(output); } finally { output.fill(0); }
}

export async function signIsolatedHinkalPayment(node: string, worker: string, request: unknown,
  vault: unknown, fingerprint: string, password: string,
  trust: {enrolledSpendingPublicKey: readonly [string, string]; acceptedProviderSigner: string}) {
  const input = encodeHinkalPaymentSigningFrame(request, vault, fingerprint, password);
  try {
    const output = await runSandbox({node, program: worker, args: [], inputLimit: MAX_HINKAL_SIGN_FRAME,
      outputLimit: MAX_HINKAL_RESPONSE_FRAME, timeoutMs: 90000, heapMb: 256}, input);
    try {
      const response = decodeHinkalPaymentResponse(output);
      return (await verifyHinkalPaymentResponse(response, request, trust.enrolledSpendingPublicKey, trust.acceptedProviderSigner)).response;
    } finally { output.fill(0); }
  } finally { input.fill(0); }
}
