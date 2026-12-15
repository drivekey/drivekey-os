import {runSandbox} from './sandbox-process';
import {decodeHinkalViewingRequest, decodeHinkalViewingResponse, encodeHinkalViewingCommand,
  HINKAL_VIEW_COMMAND_LIMIT, HINKAL_VIEW_REQUEST_LIMIT, HINKAL_VIEW_RESPONSE_LIMIT} from './hinkal-viewing-codec';
import {hinkalViewingExportFingerprint, hinkalViewingExportRequestSchema, verifyHinkalViewingAccess} from '../core/hinkal-viewing-access';
export async function parseHinkalViewingRequestBytes(node: string, parser: string, input: Buffer) {
  const output = await runSandbox({node, program: parser, args: [], inputLimit: 8192, outputLimit: HINKAL_VIEW_REQUEST_LIMIT, timeoutMs: 20000, heapMb: 128}, input);
  try {return decodeHinkalViewingRequest(output);} finally {output.fill(0);}
}
export async function parseHinkalViewingAccessBytes(node: string, parser: string, input: Buffer, account: unknown) {
  const output = await runSandbox({node, program: parser, args: [], inputLimit: 8192, outputLimit: HINKAL_VIEW_RESPONSE_LIMIT, timeoutMs: 20000, heapMb: 128}, input);
  try {return await verifyHinkalViewingAccess(decodeHinkalViewingResponse(output), account);} finally {output.fill(0);}
}
export async function exportIsolatedHinkalViewingAccess(node: string, worker: string, requestInput: unknown, account: unknown, vault: unknown,
  fingerprint: string, walletPassword: string, viewingPassword: string) {
  const request = hinkalViewingExportRequestSchema.parse(requestInput);
  const input = encodeHinkalViewingCommand(request, account, vault, fingerprint, walletPassword, viewingPassword);
  try {
    const output = await runSandbox({node, program: worker, args: [], inputLimit: HINKAL_VIEW_COMMAND_LIMIT,
      outputLimit: HINKAL_VIEW_RESPONSE_LIMIT, timeoutMs: 90000, heapMb: 256}, input);
    try {
      const result = await verifyHinkalViewingAccess(decodeHinkalViewingResponse(output), account);
      const created = Date.parse(result.createdAt), now = Date.now();
      if (result.requestFingerprint !== fingerprint || fingerprint !== hinkalViewingExportFingerprint(request) ||
          created < request.createdAtMs || created >= request.expiresAtMs || created > now || now >= request.expiresAtMs) {
        throw Error('Hinkal viewing response differs from the approved request or has expired.');
      }
      return result;
    } finally {output.fill(0);}
  } finally {input.fill(0);}
}
