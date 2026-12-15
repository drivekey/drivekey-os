// Combined USB v3 broker: encrypted bytes/public replies only; no decryption.
import {z} from 'zod';
import {assertOfflineEnvironment} from './environment';
import {readBoundedExchangeBytes, writeBoundedExchangeBytes} from './exchange-bytes';
import {parseUsbVault, isolatedUsbVaultOperation} from './usb-vault-isolation';
import {usbVaultFrame, type UsbVault} from './usb-vault-boundary-codec';
import {lifecycleAbsent, writeLifecycleExclusive} from './lifecycle-exchange';
import {safeDirectory} from '../core/files';
const password = z.string().max(256), scope = z.literal('hinkal-vault');
const commands = z.discriminatedUnion('action', [
  z.object({scope, action: z.literal('status')}).strict(), z.object({scope, action: z.literal('export-public')}).strict(),
  z.object({scope, action: z.literal('create'), password, confirmation: password, consent: z.literal(true)}).strict(),
  z.object({scope, action: z.literal('restore'), password, consent: z.literal(true)}).strict(),
  ...(['check', 'backup', 'check-backup'] as const).map(action => z.object({scope, action: z.literal(action), password}).strict()),
]);
const files = {vault: 'vault-multi-encrypted.json', public: 'wallet-multi-public.json', backup: 'vault-multi-backup.json'};
const serialized = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
export async function usbVaultOfflineAction(input: unknown, directory: string) {
  const c = commands.parse(input);
  if (c.action === 'create' && c.password !== c.confirmation) throw Error('Passphrases differ. Nothing was created.');
  await assertOfflineEnvironment(); await safeDirectory(directory);
  const snapshots = new Map<string, Buffer>();
  async function read(name: string) {const bytes = await readBoundedExchangeBytes(directory, name); snapshots.set(name, bytes); return parseUsbVault(bytes);}
  async function unchanged() {for (const [name, bytes] of snapshots) if (!bytes.equals(await readBoundedExchangeBytes(directory, name))) throw Error('Lifecycle source changed during operation.'); await assertOfflineEnvironment();}
  const reply = (vault: UsbVault | null, message: string) => ({wallet: vault?.public ?? null, message});
  if (c.action === 'status') {
    let vault: UsbVault | null = null; try {vault = await read(files.vault);} catch (e) {if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;}
    await unchanged(); return {...reply(vault, vault ? 'Encrypted vault found. Verify your passphrase and separate backup.' : 'No vault found. Create one or restore to an empty target.'), utc: new Date().toISOString(), network: 'disabled'};
  }
  if (c.action === 'create' || c.action === 'restore') {
    const targets = [files.vault, files.public]; await lifecycleAbsent(directory, targets);
    const source = c.action === 'restore' ? await read(files.backup) : null;
    await unchanged(); const vault = await isolatedUsbVaultOperation(c.action === 'create' ? 'create-v3' : 'check-v3', source, c.password); await unchanged(); await lifecycleAbsent(directory, targets);
    const written: [string, Buffer][] = [[files.vault, serialized(vault)], [files.public, serialized(vault.public)]];
    for (const [name, bytes] of written) await writeLifecycleExclusive(directory, name, bytes);
    await unchanged();
    const published = await parseUsbVault(await readBoundedExchangeBytes(directory, files.vault));
    if (!usbVaultFrame(published).equals(usbVaultFrame(vault))) throw Error('Published lifecycle vault changed.');
    for (const [name, bytes] of written) if (!bytes.equals(await readBoundedExchangeBytes(directory, name))) throw Error('Lifecycle output changed before completion.');
    await unchanged(); return reply(vault, 'Encrypted vault and public identity saved. No approval or recovery trust was restored. Verify your passphrase and a separate backup before use.');
  }
  const vault = await read(files.vault);
  if (c.action === 'export-public') {await unchanged(); await writeBoundedExchangeBytes(directory, files.public, serialized(vault.public)); await unchanged(); return reply(vault, 'Public identity exported from the encrypted vault. This is not proof of key control or authenticated chain state.');}
  const target = c.action === 'check-backup' ? await read(files.backup) : vault;
  if (JSON.stringify(target.public) !== JSON.stringify(vault.public)) throw Error('Backup belongs to another vault.');
  if (c.action === 'check-backup' && !usbVaultFrame(target).equals(usbVaultFrame(vault))) throw Error('Backup encrypted vault differs. Matching public identity is insufficient.');
  if (c.action === 'backup') await lifecycleAbsent(directory, [files.backup]);
  await unchanged(); await isolatedUsbVaultOperation('check-v3', target, c.password); await unchanged();
  if (c.action === 'backup') await writeLifecycleExclusive(directory, files.backup, serialized(vault));
  await unchanged(); return reply(vault, c.action === 'backup' ? 'Encrypted backup saved and verified. A same-device copy does not protect against losing the device.' : 'Passphrase and public identity verified. No approval or transaction was created.');
}
