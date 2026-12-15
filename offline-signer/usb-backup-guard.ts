// Combined USB only. Broker sees encrypted/public bytes; actual passphrase/key
// control is verified by the fixed one-shot v3 lifecycle key process.
import {assertOfflineEnvironment} from './environment';
import {readBoundedExchangeBytes} from './exchange-bytes';
import {parseUsbVault, isolatedUsbVaultOperation} from './usb-vault-isolation';
import {usbVaultFrame} from './usb-vault-boundary-codec';
export type UsbVerifiedBackupGuard = (expectedVaultBytes: Buffer) => Promise<void>;
const liveName = 'vault-multi-encrypted.json', backupName = 'vault-multi-backup.json';
/** Construction does not read media or unlock anything. Each command gets its
 * own guard; no saved check-backup flag or public identity is an approval. */
export function createUsbVerifiedBackupGuard(directory: string, password: string): UsbVerifiedBackupGuard {
  let pinned: {live: Buffer; backup: Buffer} | null = null, failed = false, tail: Promise<void> = Promise.resolve();
  async function unchanged(snapshot: {live: Buffer; backup: Buffer}, expected: Buffer) {
    if (!snapshot.live.equals(expected)) throw Error('Signing vault differs from verified backup scope.');
    const [live, backup] = await Promise.all([readBoundedExchangeBytes(directory, liveName), readBoundedExchangeBytes(directory, backupName)]);
    if (!live.equals(snapshot.live) || !backup.equals(snapshot.backup)) throw Error('Verified vault or backup changed. Approval invalidated.');
    await assertOfflineEnvironment();
  }
  const check = async (expected: Buffer) => {
    try {
      if (failed || !Buffer.isBuffer(expected) || expected.length < 1 || expected.length > 32768) throw Error('Verified USB backup guard is invalidated.');
      await assertOfflineEnvironment();
      if (pinned) {await unchanged(pinned, expected); return;}
      const [live, backup] = await Promise.all([readBoundedExchangeBytes(directory, liveName), readBoundedExchangeBytes(directory, backupName)]);
      if (!live.equals(expected)) throw Error('Signing vault changed before backup verification.');
      const [vault, copy] = await Promise.all([parseUsbVault(live), parseUsbVault(backup)]), frame = usbVaultFrame(vault);
      if (!frame.equals(usbVaultFrame(copy))) throw Error('Backup encrypted vault differs. Public identity equality is insufficient.');
      const snapshot = {live: Buffer.from(live), backup: Buffer.from(backup)};
      await unchanged(snapshot, expected);
      const checked = await isolatedUsbVaultOperation('check-v3', copy, password);
      if (!usbVaultFrame(checked).equals(frame)) throw Error('Verified backup key worker returned another encrypted vault.');
      await unchanged(snapshot, expected); pinned = snapshot;
    } catch (error) {failed = true; throw error;}
  };
  return expected => {const result = tail.then(() => check(expected)); tail = result.catch(() => {}); return result;};
}
