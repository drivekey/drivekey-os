// V3-only subset of the existing lifecycle IPC. Published encrypted bytes and
// accepted create-v3/check-v3 frame bytes are unchanged; v2/upgrade are rejected.
import {createHash} from 'node:crypto';
import {encodeVaultFrame, decodeVaultFrame} from './encrypted-vault-codec';
export type UsbVaultOperation = 'create-v3' | 'check-v3';
export type UsbVault = ReturnType<typeof decodeVaultFrame>;
export const USB_VAULT_MAX_VAULT = 512, USB_VAULT_MAX_COMMAND = 1600, USB_VAULT_MAX_RESPONSE = 576;
const tags = {'create-v3': 1, 'check-v3': 3} as const;
class Writer {
  chunks: Buffer[] = [];
  bytes(b: Uint8Array) {this.chunks.push(Buffer.from(b));}
  field(b: Uint8Array, max: number) {if (b.length > max) throw Error('USB vault field exceeds limit.'); const n = Buffer.alloc(2); n.writeUInt16BE(b.length); this.chunks.push(n, Buffer.from(b));}
  finish(max: number) {try {const b = Buffer.concat(this.chunks); if (b.length > max) {b.fill(0); throw Error('USB vault frame exceeds limit.');} return b;} finally {for (const b of this.chunks) b.fill(0);}}
}
class Reader {
  at = 0;
  constructor(private b: Buffer, max: number) {if (!Buffer.isBuffer(b) || b.length > max) throw Error('USB vault frame exceeds limit.');}
  bytes(n: number) {if (!Number.isSafeInteger(n) || n < 0 || this.at + n > this.b.length) throw Error('Truncated USB vault frame.'); const b = this.b.subarray(this.at, this.at + n); this.at += n; return b;}
  field(max: number) {const n = this.bytes(2).readUInt16BE(); if (n > max) throw Error('USB vault field exceeds limit.'); return this.bytes(n);}
  magic(s: string) {if (!this.bytes(8).equals(Buffer.from(s))) throw Error('Wrong USB vault frame purpose.');}
  operation(): UsbVaultOperation {const tag = this.bytes(1)[0]; if (tag === 1) return 'create-v3'; if (tag === 3) return 'check-v3'; throw Error('Unsupported USB vault operation.');}
  end() {if (this.at !== this.b.length) throw Error('Trailing USB vault frame.');}
}
function operationTag(op: UsbVaultOperation) {if (op !== 'create-v3' && op !== 'check-v3') throw Error('Unsupported USB vault operation.'); return tags[op];}
export const usbVaultFrame = encodeVaultFrame;
export const decodeUsbVault = decodeVaultFrame;
export function usbVaultBinding(op: UsbVaultOperation, vault: UsbVault | null) {
  operationTag(op);
  if (op === 'create-v3' && vault !== null) throw Error('Create cannot accept an existing key.');
  return createHash('sha256').update('DriveKey lifecycle input v1\0').update(op).update(op === 'create-v3' ? Buffer.alloc(0) : usbVaultFrame(vault)).digest();
}
export function encodeUsbVaultCommand(op: UsbVaultOperation, vault: UsbVault | null, password: string) {
  if (typeof password !== 'string' || password.length > 256) throw Error('Invalid USB vault password bounds.');
  const secret = Buffer.from(password, 'utf8'), w = new Writer();
  try {
    if (new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(secret) !== password) throw Error('Lossy USB vault password.');
    w.bytes(Buffer.from('DKLCREQ1')); w.bytes(Buffer.from([operationTag(op)])); w.bytes(usbVaultBinding(op, vault));
    w.field(op === 'create-v3' ? Buffer.alloc(0) : usbVaultFrame(vault), USB_VAULT_MAX_VAULT); w.field(secret, 1024);
    return w.finish(USB_VAULT_MAX_COMMAND);
  } finally {secret.fill(0);}
}
export function decodeUsbVaultCommand(frame: Buffer) {
  const r = new Reader(frame, USB_VAULT_MAX_COMMAND); r.magic('DKLCREQ1');
  const operation = r.operation(), binding = Buffer.from(r.bytes(32)), raw = r.field(USB_VAULT_MAX_VAULT);
  if (operation === 'create-v3' && raw.length) throw Error('Create cannot accept vault bytes.');
  const vault = operation === 'create-v3' ? null : decodeUsbVault(raw);
  const password = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(r.field(1024)); r.end();
  if (password.length > 256 || !binding.equals(usbVaultBinding(operation, vault))) throw Error('USB vault binding differs.');
  return {operation, vault, password, binding};
}
export function encodeUsbVaultResult(op: UsbVaultOperation, binding: Buffer, vault: UsbVault) {
  if (!Buffer.isBuffer(binding) || binding.length !== 32) throw Error('Invalid USB vault result.');
  const w = new Writer(); w.bytes(Buffer.from('DKLCRES1')); w.bytes(Buffer.from([operationTag(op)])); w.bytes(binding); w.field(usbVaultFrame(vault), USB_VAULT_MAX_VAULT);
  return w.finish(USB_VAULT_MAX_RESPONSE);
}
export function decodeUsbVaultResult(frame: Buffer, op: UsbVaultOperation, input: UsbVault | null) {
  const r = new Reader(frame, USB_VAULT_MAX_RESPONSE); r.magic('DKLCRES1');
  const operation = r.operation(), binding = r.bytes(32), vault = decodeUsbVault(r.field(USB_VAULT_MAX_VAULT)); r.end();
  if (operation !== op || !binding.equals(usbVaultBinding(op, input))) throw Error('USB vault response belongs to another operation/input.');
  if (op === 'check-v3' && !usbVaultFrame(vault).equals(usbVaultFrame(input))) throw Error('Checked encrypted vault changed.');
  return vault;
}
