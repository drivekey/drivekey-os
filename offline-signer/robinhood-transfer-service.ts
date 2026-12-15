// Robinhood Chain transfer broker for the combined USB. Never decrypts an encrypted vault.
import {z} from 'zod';
import {getAddress} from 'ethers';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists, exchangeSetAsideStamp, readBoundedExchangeBytes, setAsideExchangeEntry, writeBoundedExchangeBytes} from './exchange-bytes';
import {parseUsbVault as parseEncryptedVaultBytes} from './usb-vault-isolation';
import {parseRhTransferRequestBytes, isolatedRhTransferResponse} from './robinhood-transfer-isolation';
import {RH_TRANSFER_FILES, RhTransferRefusal, validateRhTransfer, rhTransferReview, verifyRhTransferResponse} from '../core/robinhood-transfer-protocol';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';
const command = z.discriminatedUnion('action', [
  z.object({scope: z.literal('robinhood-transfer'), action: z.literal('inspect')}).strict(),
  z.object({scope: z.literal('robinhood-transfer'), action: z.literal('sign'), password: z.string().max(256), fingerprint: z.string().regex(/^0x[0-9a-f]{64}$/), consent: z.literal(true)}).strict(),
]);
export async function robinhoodTransferOfflineAction(input: unknown, directory: string, backupGuard?: UsbVerifiedBackupGuard) {
  const c = command.parse(input); await assertOfflineEnvironment();
  const requestBytes = await readBoundedExchangeBytes(directory, RH_TRANSFER_FILES.request), vaultBytes = await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json');
  const r = validateRhTransfer(await parseRhTransferRequestBytes(requestBytes), Date.now(), c.action === 'sign'), v = await parseEncryptedVaultBytes(vaultBytes);
  if (v.public.deviceId !== r.deviceId || getAddress(v.public.evmAddress) !== getAddress(r.from)) throw new RhTransferRefusal('other-wallet', 'Robinhood transfer belongs to a different vault.');
  const unchanged = async () => {
    if (!requestBytes.equals(await readBoundedExchangeBytes(directory, RH_TRANSFER_FILES.request)) || !vaultBytes.equals(await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json'))) throw Error('Request or encrypted vault changed during Robinhood transfer approval.');
    validateRhTransfer(r, Date.now(), c.action === 'sign');
  };
  await unchanged();
  if (c.action === 'inspect') {
    const live = Date.now() < Date.parse(r.expiresAt);
    return {inspection: {state: live ? 'ready' : 'expired', canSign: live, review: rhTransferReview(r, false),
      message: live ? r.asset + ' transfer on Robinhood Chain. Review recipient, amount and maximum fee; nothing has been signed.' : 'Request expired. Prepare a fresh request online. Never move the clock to match a request.'}};
  }
  if (c.fingerprint !== r.fingerprint) throw Error('Robinhood transfer changed since review.');
  await backupGuard?.(vaultBytes); await unchanged(); await assertOfflineEnvironment();
  const signed = await isolatedRhTransferResponse(r, v, c.fingerprint, c.password);
  // The launcher resolves only after the key worker and descendants have exited.
  await assertOfflineEnvironment(); await unchanged(); const response = verifyRhTransferResponse(signed, r, v.public);
  await backupGuard?.(vaultBytes);
  await assertOfflineEnvironment(); await unchanged();
  // An earlier response is kept under a done- name; it is never replaced.
  const kept = await exchangeEntryExists(directory, RH_TRANSFER_FILES.response) ? await setAsideExchangeEntry(directory, RH_TRANSFER_FILES.response, exchangeSetAsideStamp()) : null;
  await writeBoundedExchangeBytes(directory, RH_TRANSFER_FILES.response, Buffer.from(JSON.stringify(response, null, 2) + '\n'));
  return {hash: response.transactionHash, message: 'Robinhood Chain ' + RH_TRANSFER_FILES.response + ' saved and verified. No funds sent.' + (kept ? ' Earlier response kept as ' + kept.to + '.' : '')};
}
