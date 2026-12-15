import {randomBytes, randomUUID} from 'node:crypto';
import {getAddress} from 'ethers';
import {z} from 'zod';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists, readBoundedExchangeBytes, writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {parseHinkalAccountBytes, parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {parseHinkalViewingRequestBytes, parseHinkalViewingAccessBytes, exportIsolatedHinkalViewingAccess} from './hinkal-viewing-isolation';
import {hinkalViewingExportFingerprint, hinkalViewingExportRequestSchema, HINKAL_VIEWING_DISCLOSURE} from '../core/hinkal-viewing-access';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';

export const HINKAL_VIEWING_FILES = Object.freeze({request: 'hinkal-viewing-request.json', access: 'hinkal-viewing-access.json'});
const base = {scope: z.literal('hinkal-viewing')};
const command = z.discriminatedUnion('action', [
  z.object({...base, action: z.literal('prepare')}).strict(), z.object({...base, action: z.literal('inspect')}).strict(),
  z.object({...base, action: z.literal('verify')}).strict(),
  z.object({...base, action: z.literal('export'), fingerprint: z.string().regex(/^0x[0-9a-f]{64}$/),
    consent: z.literal(true), password: z.string().max(256), viewingPassword: z.string().min(12).max(256)}).strict(),
]);
const node = '/opt/drivekey/node/bin/node', accountParser = '/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs';
const parser = '/opt/drivekey/drivekey-hinkal-viewing-public-parser.cjs', worker = '/opt/drivekey/drivekey-hinkal-viewing-key-worker.cjs';
export async function hinkalViewingOfflineAction(input: unknown, directory: string, backupGuard?: UsbVerifiedBackupGuard) {
  const c = command.parse(input); await assertOfflineEnvironment();
  const accountBytes = await readBoundedExchangeBytes(directory, 'hinkal-account.json');
  const {account, accountId} = await parseHinkalAccountBytes(node, accountParser, accountBytes);
  const vaultBytes = await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json');
  const vault = await parseHinkalEncryptedVaultBytes(node, accountParser, vaultBytes);
  if (account.owner !== getAddress(vault.public.evmAddress) || account.deviceId !== vault.public.deviceId) throw Error('Request belongs to another vault.');
  const unchanged = async () => {
    if (!accountBytes.equals(await readBoundedExchangeBytes(directory, 'hinkal-account.json')) ||
        !vaultBytes.equals(await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json'))) throw Error('Request changed: Hinkal account or vault changed.');
  };
  await unchanged();
  if (c.action === 'verify') {
    const bytes = await readBoundedExchangeBytes(directory, HINKAL_VIEWING_FILES.access);
    await parseHinkalViewingAccessBytes(node, parser, bytes, account); await unchanged();
    if (!bytes.equals(await readBoundedExchangeBytes(directory, HINKAL_VIEWING_FILES.access))) throw Error('Request changed: viewing file changed.');
    return {accountId, spendingAuthorized: false, message: 'Encrypted viewing file matches the enrolled account. Its viewing passphrase was not tested.'};
  }
  if (c.action === 'prepare') {
    if (await exchangeEntryExists(directory, HINKAL_VIEWING_FILES.access)) throw Error('Existing file will not be overwritten. Verify the encrypted viewing file already saved.');
    const now = Date.now(), request = hinkalViewingExportRequestSchema.parse({kind: 'drivekey-hinkal-viewing-export', version: 1,
      chainId: 1, keyProfile: account.keyProfile, requestId: randomUUID(), deviceId: account.deviceId, owner: account.owner, accountId,
      challenge: '0x' + randomBytes(32).toString('hex'), createdAtMs: now, expiresAtMs: now + 600000, acknowledgement: HINKAL_VIEWING_DISCLOSURE});
    await unchanged(); await assertOfflineEnvironment();
    await writeBoundedExchangeBytesNoReplace(directory, HINKAL_VIEWING_FILES.request, Buffer.from(JSON.stringify(request, null, 2) + '\n'));
    return {fingerprint: hinkalViewingExportFingerprint(request), spendingAuthorized: false,
      message: 'Viewing-access request prepared. Review the privacy disclosure before export.'};
  }
  const requestBytes = await readBoundedExchangeBytes(directory, HINKAL_VIEWING_FILES.request);
  const request = await parseHinkalViewingRequestBytes(node, parser, requestBytes);
  const fresh = () => {
    const now = Date.now();
    if (request.accountId !== accountId || request.owner !== account.owner || request.deviceId !== account.deviceId ||
        now < request.createdAtMs || now >= request.expiresAtMs || request.expiresAtMs - request.createdAtMs > 600000) throw Error('Request changed or viewing approval expired.');
  };
  fresh(); const fingerprint = hinkalViewingExportFingerprint(request);
  const unchangedRequest=async()=>{
    await unchanged();fresh();
    if(!requestBytes.equals(await readBoundedExchangeBytes(directory,HINKAL_VIEWING_FILES.request)))throw Error('Request changed during viewing review.');
    fresh();
  };
  await unchangedRequest();
  if (c.action === 'inspect') return {inspection: {state: 'ready', canExport: true, canSign: false,
    review: {action: 'hinkal-viewing', accountId, owner: account.owner, fingerprint, expiresAt: new Date(request.expiresAtMs).toISOString(),
      disclosure: HINKAL_VIEWING_DISCLOSURE, outputFile: HINKAL_VIEWING_FILES.access}}};
  if (c.fingerprint !== fingerprint || c.password === c.viewingPassword) throw Error('Request changed or viewing passphrase is not separate.');
  if (await exchangeEntryExists(directory, HINKAL_VIEWING_FILES.access)) throw Error('Existing file will not be overwritten.');
  await backupGuard?.(vaultBytes); await unchangedRequest(); await assertOfflineEnvironment();
  const access = await exportIsolatedHinkalViewingAccess(node, worker, request, account, vault, fingerprint, c.password, c.viewingPassword);
  await assertOfflineEnvironment(); await unchanged(); fresh();
  if (!requestBytes.equals(await readBoundedExchangeBytes(directory, HINKAL_VIEWING_FILES.request))) throw Error('Request changed during viewing export.');
  await backupGuard?.(vaultBytes);
  await assertOfflineEnvironment(); await unchangedRequest();
  await writeBoundedExchangeBytesNoReplace(directory, HINKAL_VIEWING_FILES.access, Buffer.from(JSON.stringify(access, null, 2) + '\n'));
  return {accountId, spendingAuthorized: false, message: 'Encrypted viewing access saved. Use only the separate viewing passphrase online; keep the wallet passphrase offline.'};
}
