import {runSandbox} from './sandbox-process';
import {RhTransferRefusal} from '../core/robinhood-transfer-protocol';
import {decodeRhTransferRefusalFrame, decodeRhTransferRequestFrame, encodeRhTransferSigningFrame, decodeRhTransferResponseFrame, MAX_RH_TRANSFER_REQUEST_FRAME, MAX_RH_TRANSFER_SIGN_FRAME, MAX_RH_TRANSFER_RESPONSE_FRAME} from './robinhood-transfer-boundary-codec';
const node = '/opt/drivekey/node/bin/node', parser = '/opt/drivekey/drivekey-robinhood-transfer-public-parser.cjs', signer = '/opt/drivekey/drivekey-robinhood-transfer-key-worker.cjs';
export async function parseRhTransferRequestBytes(bytes: Buffer) {
  const frame = await runSandbox({node, program: parser, args: [], inputLimit: 32768, outputLimit: MAX_RH_TRANSFER_REQUEST_FRAME, timeoutMs: 10000, heapMb: 64}, bytes);
  const refusal = decodeRhTransferRefusalFrame(frame);
  if (refusal) throw new RhTransferRefusal(refusal, 'Robinhood transfer request refused.');
  return decodeRhTransferRequestFrame(frame);
}
export async function isolatedRhTransferResponse(request: unknown, vault: unknown, fingerprint: string, password: string) {
  const frame = encodeRhTransferSigningFrame(request, vault, fingerprint, password);
  try {return decodeRhTransferResponseFrame(await runSandbox({node, program: signer, args: [], inputLimit: MAX_RH_TRANSFER_SIGN_FRAME, outputLimit: MAX_RH_TRANSFER_RESPONSE_FRAME, timeoutMs: 90000, heapMb: 128}, frame));}
  finally {frame.fill(0);}
}
