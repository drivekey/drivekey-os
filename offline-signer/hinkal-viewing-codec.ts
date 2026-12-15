import {hinkalViewingAccessSchema, hinkalViewingExportRequestSchema, HINKAL_VIEWING_DISCLOSURE} from '../core/hinkal-viewing-access';
import {W, R} from './hinkal-boundary-format';
import {encodeHinkalAccount, decodeHinkalAccount, encodeHinkalEnrollmentRequest, decodeHinkalEnrollmentRequest} from './hinkal-enrollment-codec';
import {encodeVaultFrame, decodeVaultFrame} from './encrypted-vault-codec';

export const HINKAL_VIEW_REQUEST_LIMIT = 1024, HINKAL_VIEW_COMMAND_LIMIT = 8192, HINKAL_VIEW_RESPONSE_LIMIT = 6144;
export function encodeHinkalViewingRequest(input: unknown) {
  const {kind: _kind, accountId, acknowledgement: _ack, ...base} = hinkalViewingExportRequestSchema.parse(input), w = new W();
  w.bytes(Buffer.from('DKHNVWQ1')); w.field(encodeHinkalEnrollmentRequest({...base, kind: 'drivekey-hinkal-enrollment'}), 512);
  w.bytes(Buffer.from(accountId.slice(2), 'hex')); return w.finish(HINKAL_VIEW_REQUEST_LIMIT);
}
export function decodeHinkalViewingRequest(frame: Buffer) {
  const r = new R(frame, HINKAL_VIEW_REQUEST_LIMIT); r.magic('DKHNVWQ1');
  const base = decodeHinkalEnrollmentRequest(r.field(512)), accountId = '0x' + r.bytes(32).toString('hex'); r.end();
  return hinkalViewingExportRequestSchema.parse({...base, kind: 'drivekey-hinkal-viewing-export', accountId, acknowledgement: HINKAL_VIEWING_DISCLOSURE});
}
export function encodeHinkalViewingCommand(request: unknown, account: unknown, vault: unknown,
  fingerprint: string, walletPassword: string, viewingPassword: string) {
  if (!/^0x[0-9a-f]{64}$/.test(fingerprint) || typeof walletPassword !== 'string' || typeof viewingPassword !== 'string' ||
      walletPassword.length > 256 || viewingPassword.length < 12 || viewingPassword.length > 256 || walletPassword === viewingPassword) {
    throw Error('Invalid Hinkal viewing-export passphrases or approval.');
  }
  const w = new W(); w.bytes(Buffer.from('DKHNVWK1')); w.field(encodeHinkalViewingRequest(request), HINKAL_VIEW_REQUEST_LIMIT);
  w.field(encodeHinkalAccount(account), 1024); w.field(encodeVaultFrame(vault), 512);
  w.bytes(Buffer.from(fingerprint.slice(2), 'hex')); w.text(walletPassword, 1024); w.text(viewingPassword, 1024);
  return w.finish(HINKAL_VIEW_COMMAND_LIMIT);
}
export function decodeHinkalViewingCommand(frame: Buffer) {
  const r = new R(frame, HINKAL_VIEW_COMMAND_LIMIT); r.magic('DKHNVWK1');
  const request = decodeHinkalViewingRequest(r.field(HINKAL_VIEW_REQUEST_LIMIT)), account = decodeHinkalAccount(r.field(1024)), vault = decodeVaultFrame(r.field(512));
  const fingerprint = '0x' + r.bytes(32).toString('hex'), walletPassword = r.text(1024), viewingPassword = r.text(1024); r.end();
  if (walletPassword.length > 256 || viewingPassword.length < 12 || viewingPassword.length > 256 || walletPassword === viewingPassword) throw Error('Invalid Hinkal viewing-export passphrases.');
  return {request, account, vault, fingerprint, walletPassword, viewingPassword};
}
export function encodeHinkalViewingResponse(input: unknown) {
  const a = hinkalViewingAccessSchema.parse(input), w = new W(); w.bytes(Buffer.from('DKHNVWO1'));
  w.text(a.owner, 42); w.text(a.deviceId, 36); w.bytes(Buffer.from(a.accountId.slice(2), 'hex')); w.text(a.createdAt, 32);
  w.bytes(Buffer.from(a.requestFingerprint.slice(2), 'hex')); w.bytes(Buffer.from(a.kdf.salt, 'hex'));
  w.bytes(Buffer.from(a.cipher.iv, 'hex')); w.text(a.cipher.ciphertext, 4096); w.text(a.ownerAttestation, 132);
  return w.finish(HINKAL_VIEW_RESPONSE_LIMIT);
}
export function decodeHinkalViewingResponse(frame: Buffer) {
  const r = new R(frame, HINKAL_VIEW_RESPONSE_LIMIT); r.magic('DKHNVWO1');
  const owner = r.text(42), deviceId = r.text(36), accountId = '0x' + r.bytes(32).toString('hex'), createdAt = r.text(32);
  const requestFingerprint = '0x' + r.bytes(32).toString('hex'), salt = r.bytes(16).toString('hex'), iv = r.bytes(12).toString('hex');
  const ciphertext = r.text(4096), ownerAttestation = r.text(132); r.end();
  return hinkalViewingAccessSchema.parse({kind: 'drivekey-hinkal-viewing-access', version: 1, chainId: 1, keyProfile: 'hinkal-sdk-v1',
    owner, deviceId, accountId, createdAt, requestFingerprint, kdf: {name: 'PBKDF2-SHA256', iterations: 600000, salt},
    cipher: {name: 'AES-256-GCM', iv, ciphertext}, ownerAttestation});
}
