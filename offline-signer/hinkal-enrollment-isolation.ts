import {runSandbox} from './sandbox-process';
import {decodeHinkalAccount, decodeHinkalEnrollmentRequest, encodeHinkalEnrollmentCommand,
  HINKAL_ACCOUNT_LIMIT, HINKAL_ENROLLMENT_REQUEST_LIMIT, HINKAL_ENROLLMENT_SIGN_LIMIT} from './hinkal-enrollment-codec';
import {verifyHinkalAccount, verifyHinkalEnrollment} from '../core/hinkal-account';
import {decodeVaultFrame} from './encrypted-vault-codec';

export async function parseHinkalEncryptedVaultBytes(node: string, parser: string, bytes: Buffer) {
  const output = await runSandbox({node, program: parser, args: [], inputLimit: 4096,
    outputLimit: 512, timeoutMs: 20000, heapMb: 128}, bytes);
  try { return decodeVaultFrame(output); } finally { output.fill(0); }
}

export async function parseHinkalEnrollmentBytes(node: string, parser: string, bytes: Buffer) {
  const output = await runSandbox({node, program: parser, args: [], inputLimit: 4096,
    outputLimit: HINKAL_ENROLLMENT_REQUEST_LIMIT, timeoutMs: 20000, heapMb: 128}, bytes);
  try { return decodeHinkalEnrollmentRequest(output); } finally { output.fill(0); }
}
export async function parseHinkalAccountBytes(node: string, parser: string, bytes: Buffer) {
  const output = await runSandbox({node, program: parser, args: [], inputLimit: 4096,
    outputLimit: HINKAL_ACCOUNT_LIMIT, timeoutMs: 20000, heapMb: 128}, bytes);
  try { return await verifyHinkalAccount(decodeHinkalAccount(output)); } finally { output.fill(0); }
}
export async function enrollIsolatedHinkalAccount(node: string, worker: string, request: unknown,
  vault: unknown, fingerprint: string, password: string) {
  const input = encodeHinkalEnrollmentCommand(request, vault, fingerprint, password);
  try {
    const output = await runSandbox({node, program: worker, args: [], inputLimit: HINKAL_ENROLLMENT_SIGN_LIMIT,
      outputLimit: HINKAL_ACCOUNT_LIMIT, timeoutMs: 90000, heapMb: 256}, input);
    try { return await verifyHinkalEnrollment(decodeHinkalAccount(output), request); }
    finally { output.fill(0); }
  } finally { input.fill(0); }
}
