// OFFLINE PROCESS ONLY. Existing v3 encryption/key primitives; no transaction codecs.
import {randomBytes, randomUUID, scrypt, createCipheriv, createDecipheriv} from 'node:crypto';
import {Wallet} from 'ethers';
import {Keypair} from '@solana/web3.js';
import type {MultiPublic} from '../core/multi-public-schema';
import {multiVaultSchema, type MultiVault} from './multi-vault-format';
export {multiVaultSchema, type MultiVault} from './multi-vault-format';
function derive(password: string, salt: Buffer): Promise<Buffer> {
  if (password.length < 16 || password.length > 256) throw new Error('Use a unique passphrase of 16–256 characters. Prefer several random words.');
  return new Promise((resolve, reject) => scrypt(password, salt, 32, {N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024}, (error, key) => {if(error){key?.fill(0);reject(error);}else resolve(key);}));
}
function aad(w: MultiPublic): Buffer {return Buffer.from(JSON.stringify(['DriveKey multi vault v3', w.deviceId, w.createdAt, w.evmAddress, w.solanaAddress]));}
function retainedSolSecret(sol:Keypair):Uint8Array{
  const storage=Object.getOwnPropertyDescriptor(sol,'_keypair')?.value,retained=storage&&Object.getOwnPropertyDescriptor(storage,'secretKey')?.value;
  if(!(retained instanceof Uint8Array)||retained.byteLength!==64)throw Error('Unsupported encrypted-vault key storage.');
  return retained;
}
/** Existing v3 encryption, also used by the legacy explicit v2 upgrade wrapper. */
export async function encryptMultiVault(evmKey: Uint8Array, solSeed: Uint8Array, password: string, context: {deviceId: string; createdAt: string}): Promise<MultiVault> {
  let key:Buffer|undefined,plain:Buffer|undefined,evmCopy:Buffer|undefined,retained:Uint8Array|undefined;
  try {
    evmCopy=Buffer.from(evmKey);const evm=new Wallet('0x'+evmCopy.toString('hex')),sol=Keypair.fromSeed(solSeed);retained=retainedSolSecret(sol);
    const publicData:MultiPublic={version:3,...context,evmAddress:evm.address,solanaAddress:sol.publicKey.toBase58()};
    const salt = randomBytes(32), iv = randomBytes(12);key=await derive(password,salt);plain=Buffer.concat([evmKey,solSeed]);
    const cipher = createCipheriv('aes-256-gcm', key, iv); cipher.setAAD(aad(publicData));
    return multiVaultSchema.parse({version: 3, kind: 'drivekey-multi-vault', public: publicData, kdf: 'scrypt-131072-8-1', salt: salt.toString('hex'), iv: iv.toString('hex'), ciphertext: Buffer.concat([cipher.update(plain), cipher.final()]).toString('hex'), tag: cipher.getAuthTag().toString('hex')});
  } finally {plain?.fill(0);key?.fill(0);evmCopy?.fill(0);retained?.fill(0);}
}
export async function createMultiVault(password: string): Promise<MultiVault> {
  const evm = Wallet.createRandom(), seed = randomBytes(32), evmBytes = Buffer.from(evm.privateKey.slice(2), 'hex');
  try {return await encryptMultiVault(evmBytes, seed, password, {deviceId: randomUUID(), createdAt: new Date().toISOString()});}
  finally {seed.fill(0); evmBytes.fill(0);}
}
export async function unlockMultiVault(input: unknown, password: string): Promise<{evm: Wallet; sol: Keypair}> {
  const v = multiVaultSchema.parse(input), key = await derive(password, Buffer.from(v.salt, 'hex'));
  let plain:Buffer|undefined,provisional:Buffer|undefined,final:Buffer|undefined,retained:Uint8Array|undefined,handedOff=false;
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(v.iv, 'hex')); cipher.setAAD(aad(v.public)); cipher.setAuthTag(Buffer.from(v.tag, 'hex'));
    provisional=cipher.update(Buffer.from(v.ciphertext,'hex'));final=cipher.final();plain=Buffer.concat([provisional,final]);
    const evm = new Wallet('0x' + plain.subarray(0, 32).toString('hex')), sol = Keypair.fromSeed(plain.subarray(32));
    retained=retainedSolSecret(sol);
    if (evm.address !== v.public.evmAddress || sol.publicKey.toBase58() !== v.public.solanaAddress) throw new Error('Address mismatch.');
    handedOff=true;return {evm, sol};
  } catch {throw new Error('Incorrect passphrase or damaged encrypted vault.');}
  finally {key.fill(0);plain?.fill(0);provisional?.fill(0);final?.fill(0);if(!handedOff)retained?.fill(0);}
}
