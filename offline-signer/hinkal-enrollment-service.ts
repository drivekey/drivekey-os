import {randomBytes, randomUUID} from 'node:crypto';
import {getAddress} from 'ethers';
import {z} from 'zod';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists, readBoundedExchangeBytes, writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {parseHinkalEncryptedVaultBytes, parseHinkalEnrollmentBytes, parseHinkalAccountBytes, enrollIsolatedHinkalAccount} from './hinkal-enrollment-isolation';
import {hinkalEnrollmentFingerprint, validateHinkalEnrollmentRequest} from '../core/hinkal-account';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';

export const HINKAL_ACCOUNT_FILES = Object.freeze({request: 'hinkal-enrollment-request.json', account: 'hinkal-account.json'});
const base = {scope: z.literal('hinkal-enrollment')};
const command = z.discriminatedUnion('action', [
  z.object({...base, action: z.literal('prepare')}).strict(),
  z.object({...base, action: z.literal('inspect')}).strict(),
  z.object({...base, action: z.literal('account')}).strict(),
  z.object({...base, action: z.literal('enroll'), fingerprint: z.string().regex(/^0x[0-9a-f]{64}$/),
    consent: z.literal(true), password: z.string().max(256)}).strict(),
]);
const node = '/opt/drivekey/node/bin/node';
const parser = '/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs';
const worker = '/opt/drivekey/drivekey-hinkal-enrollment-key-worker.cjs';

export async function hinkalEnrollmentOfflineAction(input: unknown, directory: string, backupGuard?: UsbVerifiedBackupGuard) {
  const c = command.parse(input); await assertOfflineEnvironment();
  const vaultBytes = await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json');
  const vault = await parseHinkalEncryptedVaultBytes(node, parser, vaultBytes);
  const assertVaultUnchanged = async () => {
    if (!vaultBytes.equals(await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json'))) throw Error('Request changed: encrypted vault changed.');
  };
  if (c.action === 'account') {
    const bytes = await readBoundedExchangeBytes(directory, HINKAL_ACCOUNT_FILES.account);
    const verified = await parseHinkalAccountBytes(node, parser, bytes);
    if (verified.account.owner !== getAddress(vault.public.evmAddress) || verified.account.deviceId !== vault.public.deviceId) throw Error('Request belongs to another vault.');
    await assertVaultUnchanged();
    if (!bytes.equals(await readBoundedExchangeBytes(directory, HINKAL_ACCOUNT_FILES.account))) throw Error('Request changed: Hinkal account changed.');
    return {accountId: verified.accountId, owner: verified.account.owner, spendingPublicKey: verified.account.spendingPublicKey,
      transactionAuthorized: false, message: 'Public Hinkal account matches this encrypted vault. No funds moved.'};
  }
  if (c.action === 'prepare') {
    if (await exchangeEntryExists(directory, HINKAL_ACCOUNT_FILES.account)) throw Error('Existing file will not be overwritten. Verify the Hinkal account already on this USB.');
    const now = Date.now(), request = validateHinkalEnrollmentRequest({kind: 'drivekey-hinkal-enrollment', version: 1,
      chainId: 1, keyProfile: 'hinkal-sdk-v1', requestId: randomUUID(), deviceId: vault.public.deviceId,
      owner: getAddress(vault.public.evmAddress), challenge: '0x' + randomBytes(32).toString('hex'), createdAtMs: now, expiresAtMs: now + 600000});
    await assertVaultUnchanged(); await assertOfflineEnvironment();
    await writeBoundedExchangeBytesNoReplace(directory, HINKAL_ACCOUNT_FILES.request, Buffer.from(JSON.stringify(request, null, 2) + '\n'));
    return {fingerprint: hinkalEnrollmentFingerprint(request), message: 'Public enrollment request prepared. Review and approve it before unlocking the vault.', transactionAuthorized: false};
  }
  const requestBytes = await readBoundedExchangeBytes(directory, HINKAL_ACCOUNT_FILES.request);
  const request = validateHinkalEnrollmentRequest(await parseHinkalEnrollmentBytes(node, parser, requestBytes));
  if (request.owner !== getAddress(vault.public.evmAddress) || request.deviceId !== vault.public.deviceId) throw Error('Request belongs to another vault.');
  const fingerprint = hinkalEnrollmentFingerprint(request);
  const unchanged = async () => {
    await assertVaultUnchanged();
    if (!requestBytes.equals(await readBoundedExchangeBytes(directory, HINKAL_ACCOUNT_FILES.request))) throw Error('Request changed during enrollment.');
    validateHinkalEnrollmentRequest(request);
  };
  await unchanged();
  if (c.action === 'inspect') return {inspection: {state: 'ready', canEnroll: true, canSign: false,
    review: {action: 'hinkal-enrollment', owner: request.owner, deviceId: request.deviceId, chainId: 1,
      keyProfile: request.keyProfile, fingerprint, expiresAt: new Date(request.expiresAtMs).toISOString(),
      purpose: 'Derive and attest the public Hinkal spending key. No transaction and no viewing-key export.'}}};
  if (fingerprint !== c.fingerprint) throw Error('Request changed since enrollment review.');
  if (await exchangeEntryExists(directory, HINKAL_ACCOUNT_FILES.account)) throw Error('Existing file will not be overwritten.');
  await backupGuard?.(vaultBytes); await unchanged();
  const result = await enrollIsolatedHinkalAccount(node, worker, request, vault, fingerprint, c.password);
  await assertOfflineEnvironment(); await unchanged();
  await backupGuard?.(vaultBytes);
  await assertOfflineEnvironment(); await unchanged();
  await writeBoundedExchangeBytesNoReplace(directory, HINKAL_ACCOUNT_FILES.account, Buffer.from(JSON.stringify(result.account, null, 2) + '\n'));
  return {accountId: result.accountId, transactionAuthorized: false,
    message: 'Verified public Hinkal account saved. Preserve the encrypted vault backup. No funds moved.'};
}
