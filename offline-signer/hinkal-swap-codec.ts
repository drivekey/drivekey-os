import {W, R, writeHinkalExpectedRequest, readHinkalExpectedRequest} from './hinkal-boundary-format';
import {parseHinkalSwapRequest, hinkalSwapResponseSchema} from '../core/hinkal-swap-protocol';
import {encodeVaultFrame, decodeVaultFrame} from './encrypted-vault-codec';

export const MAX_HINKAL_REQUEST_FRAME = 30000;
export const MAX_HINKAL_SIGN_FRAME = 32768;
export const MAX_HINKAL_RESPONSE_FRAME = 2048;
export function encodeHinkalSwapRequest(input: unknown) {
  const x = parseHinkalSwapRequest(input), w = new W();
  const reverse=x.intent.kind==='hinkal-usdc-eth-swap-review';w.bytes(Buffer.from((reverse?'DKHNSRQ':'DKHNSWQ')+x.version));
  w.text(x.requestId, 36); w.text(x.deviceId, 36); w.text(x.owner, 42);
  const amounts=x.intent.kind==='hinkal-usdc-eth-swap-review'?[x.intent.maximumDebitUsdc,x.intent.maximumFlatFeeUsdc,x.intent.minimumGrossEthWei,x.intent.minimumNetEthWei]:[x.intent.maximumDebitWei,x.intent.maximumFlatFeeWei,x.intent.minimumGrossUsdc,x.intent.minimumNetUsdc];
  w.text(amounts[0],39);if(x.intent.version===2)w.text(x.intent.maximumGrossSelectedInputUnits,39);
  for(const amount of amounts.slice(1))w.text(amount,39);
  w.text(String(x.intent.createdAtMs), 16); w.text(String(x.intent.expiresAtMs), 16);
  writeHinkalExpectedRequest(w, x.expectedRequest);
  w.text(x.envelope, 29000);
  return w.finish(MAX_HINKAL_REQUEST_FRAME);
}
export function decodeHinkalSwapRequest(frame: Buffer) {
  const r=new R(frame,MAX_HINKAL_REQUEST_FRAME);
  const magic=frame.subarray(0,8).toString('ascii');if(!['DKHNSWQ1','DKHNSRQ1','DKHNSWQ2','DKHNSRQ2'].includes(magic))throw Error('Wrong Hinkal swap frame purpose/version');
  const version=magic.endsWith('2')?2:1,reverse=magic.startsWith('DKHNSR');
  r.magic(magic);
  const requestId = r.text(36), deviceId = r.text(36), owner = r.text(42);
  const maximumDebitWei = r.text(39),maximumGrossSelectedInputUnits=version===2?r.text(39):undefined, maximumFlatFeeWei = r.text(39), minimumGrossUsdc = r.text(39), minimumNetUsdc = r.text(39);
  const createdAtMs = Number(r.text(16)), expiresAtMs = Number(r.text(16));
  const expectedRequest = readHinkalExpectedRequest(r), envelope = r.text(29000); r.end();
  const gross=version===2?{maximumGrossSelectedInputUnits}:{};
  const intent=reverse?{kind:'hinkal-usdc-eth-swap-review',version,chainId:1,maximumDebitUsdc:maximumDebitWei,...gross,maximumFlatFeeUsdc:maximumFlatFeeWei,minimumGrossEthWei:minimumGrossUsdc,minimumNetEthWei:minimumNetUsdc,createdAtMs,expiresAtMs}:{kind: 'hinkal-eth-usdc-swap-review', version, chainId: 1,maximumDebitWei,...gross, maximumFlatFeeWei, minimumGrossUsdc, minimumNetUsdc, createdAtMs, expiresAtMs};
  const value = parseHinkalSwapRequest({kind: 'drivekey-hinkal-swap', version, requestId, deviceId, owner,
    keyProfile: 'hinkal-sdk-v1', intent,
    expectedRequest, envelope});
  if (!frame.equals(encodeHinkalSwapRequest(value))) throw Error('Noncanonical Hinkal request frame.');
  return value;
}
export function encodeHinkalSigningFrame(request: unknown, vault: unknown, fingerprint: string, password: string) {
  if (!/^0x[0-9a-f]{64}$/.test(fingerprint) || typeof password !== 'string' || password.length > 256) throw Error('Invalid Hinkal signing command.');
  const q=parseHinkalSwapRequest(request),w = new W(); w.bytes(Buffer.from('DKHNSWK'+q.version)); w.field(encodeHinkalSwapRequest(q), MAX_HINKAL_REQUEST_FRAME);
  w.field(encodeVaultFrame(vault), 512); w.bytes(Buffer.from(fingerprint.slice(2), 'hex')); w.text(password, 1024);
  return w.finish(MAX_HINKAL_SIGN_FRAME);
}
export function decodeHinkalSigningFrame(frame: Buffer) {
  const r=new R(frame,MAX_HINKAL_SIGN_FRAME);
  const magic=frame.subarray(0,8).toString('ascii');if(!['DKHNSWK1','DKHNSWK2'].includes(magic))throw Error('Wrong Hinkal signing frame purpose/version');
  const version=magic.endsWith('2')?2:1; r.magic(magic);
  const request = decodeHinkalSwapRequest(r.field(MAX_HINKAL_REQUEST_FRAME));
  if(request.version!==version)throw Error('Hinkal signing/request frame versions differ.');
  const vault = decodeVaultFrame(r.field(512)), fingerprint = '0x' + r.bytes(32).toString('hex'), password = r.text(1024); r.end();
  if (password.length > 256) throw Error('Hinkal passphrase exceeds limit.');
  return {request, vault, fingerprint, password};
}
export function encodeHinkalResponse(input: unknown) {
  const s = hinkalSwapResponseSchema.parse(input), w = new W(); w.bytes(Buffer.from('DKHNSWO'+s.version));
  for (const value of [s.requestId, s.deviceId]) w.text(value, 36);
  w.text(s.owner, 42); w.bytes(Buffer.from(s.fingerprint.slice(2), 'hex')); w.text(s.jobId, 256);
  w.text(s.signedMessageHash, 78); w.text(s.signedAt, 64); w.list(s.spendingPublicKey); w.list(s.eddsaSignature.R8); w.text(s.eddsaSignature.S, 78);
  return w.finish(MAX_HINKAL_RESPONSE_FRAME);
}
export function decodeHinkalResponse(frame: Buffer) {
  const r=new R(frame,MAX_HINKAL_RESPONSE_FRAME);
  const magic=frame.subarray(0,8).toString('ascii');if(!['DKHNSWO1','DKHNSWO2'].includes(magic))throw Error('Wrong Hinkal response frame purpose/version');
  const version=magic.endsWith('2')?2:1; r.magic(magic);
  const requestId = r.text(36), deviceId = r.text(36), owner = r.text(42), fingerprint = '0x' + r.bytes(32).toString('hex');
  const jobId = r.text(256), signedMessageHash = r.text(78), signedAt = r.text(64), spendingPublicKey = r.list(2), R8 = r.list(2), S = r.text(78); r.end();
  return hinkalSwapResponseSchema.parse({kind: 'drivekey-hinkal-swap-response', version, requestId, deviceId, owner, fingerprint,
    jobId, signedMessageHash, signedAt, spendingPublicKey, eddsaSignature: {R8, S}, keyProfile: 'hinkal-sdk-v1', chainId: 1});
}

