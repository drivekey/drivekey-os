// Purpose-specific binary transport. Secret workers never parse uploaded JSON.
import {customerEnrollmentRequestSchema, customerEnrollmentApprovalSchema} from '../core/customer-enrollment';
import {multiPublicSchema} from '../core/multi-public-schema';
import {W, R} from './hinkal-boundary-format';
import {encodeVaultFrame, decodeVaultFrame} from './encrypted-vault-codec';

export const CUSTOMER_REQUEST_FRAME_LIMIT = 2048;
export const CUSTOMER_APPROVAL_FRAME_LIMIT = 1024;
export const CUSTOMER_COMMAND_FRAME_LIMIT = 4096;
function writeWallet(w: W, input: unknown) {
  const value = multiPublicSchema.parse(input);
  w.text(value.deviceId, 36); w.text(value.createdAt, 32);
  w.text(value.evmAddress, 42); w.text(value.solanaAddress, 44);
}
function readWallet(r: R) {
  return multiPublicSchema.parse({version: 3, deviceId: r.text(36), createdAt: r.text(32),
    evmAddress: r.text(42), solanaAddress: r.text(44)});
}
export function encodeCustomerEnrollmentRequest(input: unknown) {
  const value = customerEnrollmentRequestSchema.parse(input), w = new W(); w.bytes(Buffer.from('DKCENRQ1'));
  w.text(value.requestId, 36); w.text(value.installationId, 36); w.bytes(Buffer.from(value.nonce, 'hex'));
  w.text(value.createdAt, 32); w.text(value.expiresAt, 32); w.text(value.release.releaseId, 80);
  for (const name of ['clientSha256', 'usbImageSha256', 'protocolPolicySha256'] as const) w.bytes(Buffer.from(value.release[name], 'hex'));
  w.list(value.capabilities, 32);
  for (const name of ['maximumAggregateDebitUsdMicros', 'maximumRouteDebitUsdMicros', 'maximumChargedFeesUsdMicros'] as const) w.text(value.limits[name], 15);
  w.count(value.limits.maximumSlippageBps);
  w.count(value.expectedWallet === null ? 0 : 1);
  if (value.expectedWallet !== null) writeWallet(w, value.expectedWallet);
  return w.finish(CUSTOMER_REQUEST_FRAME_LIMIT);
}
export function decodeCustomerEnrollmentRequest(frame: Buffer) {
  const r = new R(frame, CUSTOMER_REQUEST_FRAME_LIMIT); r.magic('DKCENRQ1');
  const value = customerEnrollmentRequestSchema.parse({kind: 'drivekey-customer-enrollment-request', version: 1, chainId: 1,
    requestId: r.text(36), installationId: r.text(36), nonce: r.bytes(32).toString('hex'),
    createdAt: r.text(32), expiresAt: r.text(32), release: {releaseId: r.text(80),
      clientSha256: r.bytes(32).toString('hex'), usbImageSha256: r.bytes(32).toString('hex'), protocolPolicySha256: r.bytes(32).toString('hex')},
    capabilities: r.list(10, 32), limits: {maximumAggregateDebitUsdMicros: r.text(15),
      maximumRouteDebitUsdMicros: r.text(15), maximumChargedFeesUsdMicros: r.text(15), maximumSlippageBps: r.count(100),
      approvalPolicy: 'exact-bounded-only', maximumConcurrentFundedOperations: 1, automaticRebroadcast: false},
    expectedWallet: r.count(1) === 1 ? readWallet(r) : null});
  r.end(); if (!frame.equals(encodeCustomerEnrollmentRequest(value))) throw Error('Noncanonical customer request frame.');
  return value;
}
export function encodeCustomerEnrollmentApproval(input: unknown) {
  const value = customerEnrollmentApprovalSchema.parse(input), w = new W(); w.bytes(Buffer.from('DKCENAP1'));
  w.bytes(Buffer.from(value.requestSha256, 'hex')); w.text(value.installationId, 36); writeWallet(w, value.wallet);
  w.text(value.approvedAt, 32); w.text(value.signature, 132); return w.finish(CUSTOMER_APPROVAL_FRAME_LIMIT);
}
export function decodeCustomerEnrollmentApproval(frame: Buffer) {
  const r = new R(frame, CUSTOMER_APPROVAL_FRAME_LIMIT); r.magic('DKCENAP1');
  const value = customerEnrollmentApprovalSchema.parse({kind: 'drivekey-customer-enrollment-approval', version: 1,
    requestSha256: r.bytes(32).toString('hex'), installationId: r.text(36), wallet: readWallet(r),
    approvedAt: r.text(32), signature: r.text(132)});
  r.end(); if (!frame.equals(encodeCustomerEnrollmentApproval(value))) throw Error('Noncanonical customer approval frame.');
  return value;
}
export function encodeCustomerEnrollmentCommand(request: unknown, vault: unknown, requestSha256: string, walletSha256: string, password: string) {
  if (![requestSha256, walletSha256].every(value => /^[a-f0-9]{64}$/.test(value)) ||
      typeof password !== 'string' || password.length > 256) throw Error('Invalid customer enrollment command.');
  const w = new W();
  try {
    w.bytes(Buffer.from('DKCENKY1')); w.field(encodeCustomerEnrollmentRequest(request), CUSTOMER_REQUEST_FRAME_LIMIT);
    w.field(encodeVaultFrame(vault), 512); w.bytes(Buffer.from(requestSha256, 'hex')); w.bytes(Buffer.from(walletSha256, 'hex'));
    w.text(password, 1024); return w.finish(CUSTOMER_COMMAND_FRAME_LIMIT);
  } finally {for (const chunk of w.chunks) chunk.fill(0);}
}
export function decodeCustomerEnrollmentCommand(frame: Buffer) {
  const r = new R(frame, CUSTOMER_COMMAND_FRAME_LIMIT); r.magic('DKCENKY1');
  const request = decodeCustomerEnrollmentRequest(r.field(CUSTOMER_REQUEST_FRAME_LIMIT)), vault = decodeVaultFrame(r.field(512));
  const requestSha256 = r.bytes(32).toString('hex'), walletSha256 = r.bytes(32).toString('hex'), password = r.text(1024);
  r.end(); if (password.length > 256) throw Error('Customer passphrase exceeds its limit.');
  return {request, vault, requestSha256, walletSha256, password};
}
