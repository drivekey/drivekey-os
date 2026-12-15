// Shared encrypted v3 vault transport. No product setup or transaction authority.
import bs58 from 'bs58';
import {multiVaultSchema} from './multi-vault-format';
export function encodeVaultFrame(input: unknown) {
  const vault = multiVaultSchema.parse(input), chunks: Buffer[] = [Buffer.from('DKVAULT3')];
  for (const [value, max] of [[vault.public.deviceId, 36], [vault.public.createdAt, 64], [vault.public.evmAddress, 42]] as const) {
    const bytes = Buffer.from(value, 'utf8'); if (bytes.length > max) throw Error('Vault field exceeds limit.');
    const size = Buffer.alloc(2); size.writeUInt16BE(bytes.length); chunks.push(size, bytes);
  }
  chunks.push(Buffer.from(bs58.decode(vault.public.solanaAddress)));
  for (const value of [vault.salt, vault.iv, vault.ciphertext, vault.tag]) chunks.push(Buffer.from(value, 'hex'));
  return Buffer.concat(chunks);
}
export function decodeVaultFrame(frame: Buffer) {
  if (!Buffer.isBuffer(frame) || frame.length > 512) throw Error('Vault frame exceeds limit.');
  let at = 0;
  const read = (size: number) => {if (at + size > frame.length) throw Error('Truncated vault frame.'); const bytes = frame.subarray(at, at + size); at += size; return bytes;};
  const text = (max: number) => {const size = read(2).readUInt16BE(); if (size > max) throw Error('Vault field exceeds limit.'); return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(read(size));};
  if (!read(8).equals(Buffer.from('DKVAULT3'))) throw Error('Wrong encrypted vault format.');
  const deviceId = text(36), createdAt = text(64), evmAddress = text(42), solanaAddress = bs58.encode(read(32));
  const salt = read(32).toString('hex'), iv = read(12).toString('hex'), ciphertext = read(64).toString('hex'), tag = read(16).toString('hex');
  if (at !== frame.length) throw Error('Trailing vault frame.');
  return multiVaultSchema.parse({kind: 'drivekey-multi-vault', version: 3, public: {version: 3, deviceId, createdAt, evmAddress, solanaAddress}, kdf: 'scrypt-131072-8-1', salt, iv, ciphertext, tag});
}
