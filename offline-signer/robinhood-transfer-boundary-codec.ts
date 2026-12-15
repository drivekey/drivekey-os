// Internal bounded transport between the broker, the public parser and the key process. Not a file format.
import {rhTransferSchema, rhTransferResponseSchema, RH_REFUSAL_REASONS, type RhRefusalReason, type RhTransferRequest} from '../core/robinhood-transfer-protocol';
import {encodeVaultFrame, decodeVaultFrame} from './encrypted-vault-codec';
export const MAX_RH_TRANSFER_REQUEST_FRAME = 4096, MAX_RH_TRANSFER_SIGN_FRAME = 8192, MAX_RH_TRANSFER_RESPONSE_FRAME = 4096;
const ASSETS = ['ETH', 'WETH', 'USDG'] as const;
class Writer {
  private chunks: Buffer[] = [];
  bytes(b: Uint8Array) {this.chunks.push(Buffer.from(b));}
  short(n: number) {if (!Number.isInteger(n) || n < 0 || n > 65535) throw Error('Invalid boundary length.'); const b = Buffer.alloc(2); b.writeUInt16BE(n); this.chunks.push(b);}
  field(b: Uint8Array, max: number) {if (b.length > max) throw Error('Boundary field exceeds limit.'); this.short(b.length); this.bytes(b);}
  text(s: string, max: number) {const b = Buffer.from(s, 'utf8'); try {if (new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(b) !== s) throw Error('Lossy boundary text.'); this.field(b, max);} finally {b.fill(0);}}
  finish(max: number) {try {const b = Buffer.concat(this.chunks); if (b.length > max) {b.fill(0); throw Error('Boundary frame exceeds limit.');} return b;} finally {for (const b of this.chunks) b.fill(0);}}
}
class Reader {
  private at = 0;
  constructor(private b: Buffer, max: number) {if (!Buffer.isBuffer(b) || b.length > max) throw Error('Boundary frame exceeds limit.');}
  bytes(n: number) {if (!Number.isSafeInteger(n) || n < 0 || this.at + n > this.b.length) throw Error('Truncated boundary frame.'); const b = this.b.subarray(this.at, this.at + n); this.at += n; return b;}
  short() {return this.bytes(2).readUInt16BE();}
  field(max: number) {const n = this.short(); if (n > max) throw Error('Boundary field exceeds limit.'); return this.bytes(n);}
  text(max: number) {return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(this.field(max));}
  magic(s: string) {if (!this.bytes(8).equals(Buffer.from(s, 'ascii'))) throw Error('Wrong boundary purpose/version.');}
  end() {if (this.at !== this.b.length) throw Error('Unexpected boundary data.');}
}
const digest = (r: Reader) => '0x' + r.bytes(32).toString('hex');
const hex = (s: string) => Buffer.from(s.slice(2), 'hex');

/** The parser's refusal: a purpose tag and one index into the closed reason list. No text and no request value. */
export function encodeRhTransferRefusalFrame(reason: RhRefusalReason) {
  const index = RH_REFUSAL_REASONS.indexOf(reason); if (index < 0) throw Error('Unknown refusal reason.');
  return Buffer.concat([Buffer.from('DKRHTFX1', 'ascii'), Buffer.from([index + 1])]);
}
export function decodeRhTransferRefusalFrame(frame: Buffer): RhRefusalReason | null {
  if (!Buffer.isBuffer(frame) || frame.length !== 9 || !frame.subarray(0, 8).equals(Buffer.from('DKRHTFX1', 'ascii'))) return null;
  return RH_REFUSAL_REASONS[frame[8] - 1] ?? null;
}
export function encodeRhTransferRequestFrame(input: unknown) {
  const r = rhTransferSchema.parse(input), w = new Writer();
  w.bytes(Buffer.from('DKRHTFR1')); w.bytes(Buffer.from([r.version, ASSETS.indexOf(r.asset) + 1]));
  for (const s of [r.requestId, r.deviceId]) w.text(s, 36);
  for (const s of [r.createdAt, r.expiresAt]) w.text(s, 64);
  for (const s of [r.from, r.recipient]) w.text(s, 42);
  w.text(r.amount, 78); w.field(hex(r.unsignedTransaction), 511); w.bytes(hex(r.fingerprint));
  if (r.asset !== 'ETH') {w.text(r.token, 42); w.bytes(hex(r.proxyCodeHash)); w.text(r.implementation, 42); w.bytes(hex(r.implementationCodeHash));}
  return w.finish(MAX_RH_TRANSFER_REQUEST_FRAME);
}
export function decodeRhTransferRequestFrame(frame: Buffer): RhTransferRequest {
  const r = new Reader(frame, MAX_RH_TRANSFER_REQUEST_FRAME); r.magic('DKRHTFR1');
  const head = r.bytes(2), asset = ASSETS[head[1] - 1];
  if (head[0] !== 1 || !asset) throw Error('Unsupported Robinhood transfer version or asset.');
  const requestId = r.text(36), deviceId = r.text(36), createdAt = r.text(64), expiresAt = r.text(64), from = r.text(42), recipient = r.text(42), amount = r.text(78),
    unsignedTransaction = '0x' + r.field(511).toString('hex'), fingerprint = digest(r);
  const identity = asset === 'ETH' ? {} : {token: r.text(42), proxyCodeHash: digest(r), implementation: r.text(42), implementationCodeHash: digest(r)};
  r.end();
  return rhTransferSchema.parse({version: 1, network: 'robinhood', chainId: 4663, kind: 'transfer', requestId, deviceId, createdAt, expiresAt, from, recipient, amount, unsignedTransaction, asset, ...identity, fingerprint});
}
export function encodeRhTransferSigningFrame(request: unknown, vault: unknown, fingerprint: string, password: string) {
  if (!/^0x[0-9a-f]{64}$/.test(fingerprint) || typeof password !== 'string' || password.length > 256) throw Error('Invalid Robinhood transfer signing command.');
  const w = new Writer(); w.bytes(Buffer.from('DKRHTFK1')); w.field(encodeRhTransferRequestFrame(request), MAX_RH_TRANSFER_REQUEST_FRAME); w.field(encodeVaultFrame(vault), 512);
  w.bytes(hex(fingerprint)); w.text(password, 1024); return w.finish(MAX_RH_TRANSFER_SIGN_FRAME);
}
export function decodeRhTransferSigningFrame(frame: Buffer) {
  const r = new Reader(frame, MAX_RH_TRANSFER_SIGN_FRAME); r.magic('DKRHTFK1');
  const request = decodeRhTransferRequestFrame(r.field(MAX_RH_TRANSFER_REQUEST_FRAME)), vault = decodeVaultFrame(r.field(512)), fingerprint = digest(r), password = r.text(1024); r.end();
  if (password.length > 256) throw Error('Passphrase exceeds limit.');
  return {request, vault, fingerprint, password};
}
export function encodeRhTransferResponseFrame(input: unknown) {
  const s = rhTransferResponseSchema.parse(input), w = new Writer(); w.bytes(Buffer.from('DKRHTFS1')); w.bytes(Buffer.from([s.version]));
  w.text(s.requestId, 36); w.text(s.deviceId, 36); w.bytes(hex(s.fingerprint)); w.text(s.signedAt, 64);
  w.field(hex(s.rawSignedTransaction), 1023); w.bytes(hex(s.approvalSignature)); w.bytes(hex(s.transactionHash)); return w.finish(MAX_RH_TRANSFER_RESPONSE_FRAME);
}
export function decodeRhTransferResponseFrame(frame: Buffer) {
  const r = new Reader(frame, MAX_RH_TRANSFER_RESPONSE_FRAME); r.magic('DKRHTFS1'); if (r.bytes(1)[0] !== 1) throw Error('Unsupported Robinhood transfer response version.');
  const requestId = r.text(36), deviceId = r.text(36), fingerprint = digest(r), signedAt = r.text(64), rawSignedTransaction = '0x' + r.field(1023).toString('hex'),
    approvalSignature = '0x' + r.bytes(65).toString('hex'), transactionHash = digest(r); r.end();
  return rhTransferResponseSchema.parse({version: 1, requestId, deviceId, fingerprint, signedAt, rawSignedTransaction, approvalSignature, transactionHash});
}
