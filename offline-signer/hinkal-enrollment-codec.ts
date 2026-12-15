import {hinkalAccountSchema, hinkalEnrollmentRequestSchema} from '../core/hinkal-account';
import {W, R} from './hinkal-boundary-format';
import {encodeVaultFrame, decodeVaultFrame} from './encrypted-vault-codec';

export const HINKAL_ENROLLMENT_REQUEST_LIMIT = 512;
export const HINKAL_ENROLLMENT_SIGN_LIMIT = 3072;
export const HINKAL_ACCOUNT_LIMIT = 1024;
export function encodeHinkalEnrollmentRequest(input: unknown) {
  const r = hinkalEnrollmentRequestSchema.parse(input), w = new W(); w.bytes(Buffer.from('DKHNENQ1'));
  w.text(r.requestId, 36); w.text(r.deviceId, 36); w.text(r.owner, 42); w.bytes(Buffer.from(r.challenge.slice(2), 'hex'));
  w.text(String(r.createdAtMs), 16); w.text(String(r.expiresAtMs), 16);
  return w.finish(HINKAL_ENROLLMENT_REQUEST_LIMIT);
}
export function decodeHinkalEnrollmentRequest(frame: Buffer) {
  const r = new R(frame, HINKAL_ENROLLMENT_REQUEST_LIMIT); r.magic('DKHNENQ1');
  const requestId = r.text(36), deviceId = r.text(36), owner = r.text(42), challenge = '0x' + r.bytes(32).toString('hex');
  const createdAtMs = Number(r.text(16)), expiresAtMs = Number(r.text(16)); r.end();
  const result = hinkalEnrollmentRequestSchema.parse({kind: 'drivekey-hinkal-enrollment', version: 1, chainId: 1,
    keyProfile: 'hinkal-sdk-v1', requestId, deviceId, owner, challenge, createdAtMs, expiresAtMs});
  if (!frame.equals(encodeHinkalEnrollmentRequest(result))) throw Error('Noncanonical Hinkal enrollment request.');
  return result;
}
export function encodeHinkalEnrollmentCommand(request: unknown, vault: unknown, fingerprint: string, password: string) {
  if (!/^0x[0-9a-f]{64}$/.test(fingerprint) || typeof password !== 'string' || password.length > 256) throw Error('Invalid Hinkal enrollment command.');
  const w = new W(); w.bytes(Buffer.from('DKHNENK1')); w.field(encodeHinkalEnrollmentRequest(request), HINKAL_ENROLLMENT_REQUEST_LIMIT);
  w.field(encodeVaultFrame(vault), 512); w.bytes(Buffer.from(fingerprint.slice(2), 'hex')); w.text(password, 1024);
  return w.finish(HINKAL_ENROLLMENT_SIGN_LIMIT);
}
export function decodeHinkalEnrollmentCommand(frame: Buffer) {
  const r = new R(frame, HINKAL_ENROLLMENT_SIGN_LIMIT); r.magic('DKHNENK1');
  const request = decodeHinkalEnrollmentRequest(r.field(HINKAL_ENROLLMENT_REQUEST_LIMIT)), vault = decodeVaultFrame(r.field(512));
  const fingerprint = '0x' + r.bytes(32).toString('hex'), password = r.text(1024); r.end();
  if (password.length > 256) throw Error('Hinkal enrollment passphrase exceeds limit.');
  return {request, vault, fingerprint, password};
}
export function encodeHinkalAccount(input: unknown) {
  const a = hinkalAccountSchema.parse(input), w = new W(); w.bytes(Buffer.from('DKHNENO1'));
  w.text(a.deviceId, 36); w.text(a.owner, 42); w.list(a.spendingPublicKey); w.text(a.requestId, 36);
  w.bytes(Buffer.from(a.requestFingerprint.slice(2), 'hex')); w.text(a.enrolledAt, 32); w.text(a.ownerAttestation, 132);
  w.list(a.spendingAttestation.R8); w.text(a.spendingAttestation.S, 78);
  return w.finish(HINKAL_ACCOUNT_LIMIT);
}
export function decodeHinkalAccount(frame: Buffer) {
  const r = new R(frame, HINKAL_ACCOUNT_LIMIT); r.magic('DKHNENO1');
  const deviceId = r.text(36), owner = r.text(42), spendingPublicKey = r.list(2), requestId = r.text(36);
  const requestFingerprint = '0x' + r.bytes(32).toString('hex'), enrolledAt = r.text(32), ownerAttestation = r.text(132);
  const R8 = r.list(2), S = r.text(78); r.end();
  return hinkalAccountSchema.parse({kind: 'drivekey-hinkal-account', version: 1, chainId: 1, keyProfile: 'hinkal-sdk-v1',
    deviceId, owner, spendingPublicKey, requestId, requestFingerprint, enrolledAt, ownerAttestation, spendingAttestation: {R8, S}});
}
