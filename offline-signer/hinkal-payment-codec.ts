import {parseHinkalPaymentRequest, hinkalPaymentResponseSchema} from '../core/hinkal-payment-protocol';
import {encodeVaultFrame, decodeVaultFrame} from './encrypted-vault-codec';
import {W, R, writeHinkalExpectedRequest, readHinkalExpectedRequest} from './hinkal-boundary-format';
import {MAX_HINKAL_REQUEST_FRAME, MAX_HINKAL_SIGN_FRAME, MAX_HINKAL_RESPONSE_FRAME} from './hinkal-swap-codec';

export function encodeHinkalPaymentRequest(input: unknown) {
  const x = parseHinkalPaymentRequest(input), w = new W(); w.bytes(Buffer.from('DKHNPYQ'+x.version));
  w.text(x.requestId, 36); w.text(x.deviceId, 36); w.text(x.owner, 42);
  w.text(x.intent.token, 42); w.text(x.intent.recipientInfo, 512);
  w.text(x.intent.recipientAmount, 39); w.text(x.intent.maximumTotalDebit, 39);
  if(x.intent.version===2)w.text(x.intent.maximumGrossSelectedInputUnits,39);
  w.text(x.intent.maximumTotalFee, 39);
  w.text(String(x.intent.createdAtMs), 16); w.text(String(x.intent.expiresAtMs), 16);
  writeHinkalExpectedRequest(w, x.expectedRequest); w.text(x.envelope, 28000);
  return w.finish(MAX_HINKAL_REQUEST_FRAME);
}
export function decodeHinkalPaymentRequest(frame: Buffer) {
  const r=new R(frame,MAX_HINKAL_REQUEST_FRAME);
  const magic=frame.subarray(0,8).toString('ascii');if(!['DKHNPYQ1','DKHNPYQ2'].includes(magic))throw Error('Wrong Hinkal payment frame purpose/version.');
  const version=magic.endsWith('2')?2:1; r.magic(magic);
  const requestId = r.text(36), deviceId = r.text(36), owner = r.text(42);
  const token = r.text(42), recipientInfo = r.text(512), recipientAmount = r.text(39), maximumTotalDebit = r.text(39),maximumGrossSelectedInputUnits=version===2?r.text(39):undefined, maximumTotalFee = r.text(39);
  const createdAtMs = Number(r.text(16)), expiresAtMs = Number(r.text(16));
  const expectedRequest = readHinkalExpectedRequest(r), envelope = r.text(28000); r.end();
  const value = parseHinkalPaymentRequest({kind: 'drivekey-hinkal-payment', version, requestId, deviceId, owner,
    keyProfile: 'hinkal-sdk-v1', intent: {kind: 'hinkal-private-payment-review', version, chainId: 1,
      token, recipientInfo, recipientAmount, maximumTotalDebit,...(version===2?{maximumGrossSelectedInputUnits}:{}), maximumTotalFee, createdAtMs, expiresAtMs}, expectedRequest, envelope});
  if (!frame.equals(encodeHinkalPaymentRequest(value))) throw Error('Noncanonical Hinkal payment frame.');
  return value;
}
export function encodeHinkalPaymentSigningFrame(request: unknown, vault: unknown, fingerprint: string, password: string) {
  if (!/^0x[0-9a-f]{64}$/.test(fingerprint) || typeof password !== 'string' || password.length > 256) throw Error('Invalid Hinkal payment command.');
  const q=parseHinkalPaymentRequest(request),w = new W(); w.bytes(Buffer.from('DKHNPYK'+q.version)); w.field(encodeHinkalPaymentRequest(q), MAX_HINKAL_REQUEST_FRAME);
  w.field(encodeVaultFrame(vault), 512); w.bytes(Buffer.from(fingerprint.slice(2), 'hex')); w.text(password, 1024);
  return w.finish(MAX_HINKAL_SIGN_FRAME);
}
export function decodeHinkalPaymentSigningFrame(frame: Buffer) {
  const r=new R(frame,MAX_HINKAL_SIGN_FRAME);
  const magic=frame.subarray(0,8).toString('ascii');if(!['DKHNPYK1','DKHNPYK2'].includes(magic))throw Error('Wrong Hinkal payment frame purpose/version.');
  const version=magic.endsWith('2')?2:1; r.magic(magic);
  const request = decodeHinkalPaymentRequest(r.field(MAX_HINKAL_REQUEST_FRAME));
  if(request.version!==version)throw Error('Hinkal signing/request frame versions differ.');
  const vault = decodeVaultFrame(r.field(512)), fingerprint = '0x' + r.bytes(32).toString('hex'), password = r.text(1024); r.end();
  if (password.length > 256) throw Error('Hinkal payment passphrase exceeds limit.');
  return {request, vault, fingerprint, password};
}
export function encodeHinkalPaymentResponse(input: unknown) {
  const s = hinkalPaymentResponseSchema.parse(input), w = new W(); w.bytes(Buffer.from('DKHNPYO'+s.version));
  w.text(s.requestId, 36); w.text(s.deviceId, 36); w.text(s.owner, 42); w.bytes(Buffer.from(s.fingerprint.slice(2), 'hex'));
  w.text(s.jobId, 256); w.text(s.signedMessageHash, 78); w.text(s.signedAt, 64);
  w.list(s.spendingPublicKey); w.list(s.eddsaSignature.R8); w.text(s.eddsaSignature.S, 78);
  return w.finish(MAX_HINKAL_RESPONSE_FRAME);
}
export function decodeHinkalPaymentResponse(frame: Buffer) {
  const r=new R(frame,MAX_HINKAL_RESPONSE_FRAME);
  const magic=frame.subarray(0,8).toString('ascii');if(!['DKHNPYO1','DKHNPYO2'].includes(magic))throw Error('Wrong Hinkal payment frame purpose/version.');
  const version=magic.endsWith('2')?2:1; r.magic(magic);
  const requestId = r.text(36), deviceId = r.text(36), owner = r.text(42), fingerprint = '0x' + r.bytes(32).toString('hex');
  const jobId = r.text(256), signedMessageHash = r.text(78), signedAt = r.text(64), spendingPublicKey = r.list(2), R8 = r.list(2), S = r.text(78); r.end();
  return hinkalPaymentResponseSchema.parse({kind: 'drivekey-hinkal-payment-response', version, requestId, deviceId,
    owner, fingerprint, jobId, signedMessageHash, signedAt, spendingPublicKey, eddsaSignature: {R8, S}, keyProfile: 'hinkal-sdk-v1', chainId: 1});
}
