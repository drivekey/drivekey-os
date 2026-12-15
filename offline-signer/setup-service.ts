// One bounded offline session. Existing isolated key workers still exit after
// each operation; this broker handles only encrypted files and public results.
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {assertOfflineEnvironment} from './environment';
import {safeDirectory} from '../core/files';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {exchangeEntryExists, readBoundedExchangeBytes, writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {usbVaultOfflineAction} from './usb-vault-service';
import {createUsbVerifiedBackupGuard} from './usb-backup-guard';
import {hinkalEnrollmentOfflineAction} from './hinkal-enrollment-service';
import {hinkalViewingOfflineAction} from './hinkal-viewing-service';

const password = z.string().max(256);
export const setupCommandSchema = z.union([
  z.object({scope: z.literal('setup'), action: z.literal('inspect')}).strict(),
  z.object({scope: z.literal('setup'), action: z.literal('complete'), mode: z.enum(['create', 'resume', 'restore']),
    snapshot: z.string().regex(/^[0-9a-f]{64}$/), password, confirmation: password,
    consent: z.literal(true), enrollmentConsent: z.literal(true),
    viewing: z.union([z.object({enabled: z.literal(false)}).strict(),
      z.object({enabled: z.literal(true), password: z.string().min(12).max(256),
        confirmation: z.string().min(12).max(256), consent: z.literal(true)}).strict()]),
  }).strict(),
]).superRefine((command, context) => {
  if (command.action === 'complete' && command.mode === 'create' && command.password.length < 16)
    context.addIssue({code: 'custom', path: ['password'], message: 'Use a wallet passphrase of 16–256 characters.'});
});
const FILES = {vault: 'vault-multi-encrypted.json', backup: 'vault-multi-backup.json', public: 'wallet-multi-public.json',
  enrollmentRequest: 'hinkal-enrollment-request.json', account: 'hinkal-account.json',
  viewingRequest: 'hinkal-viewing-request.json', viewing: 'hinkal-viewing-access.json'} as const;
type Stage = 'preflight' | 'wallet' | 'public-identity' | 'backup' | 'hinkal-account' | 'viewing-access' | 'final-verification';
type Step = {stage: Stage; state: 'verified'};
export class SetupStageError extends Error {
  constructor(readonly stage: Stage, readonly completed: Step[]) {super('Offline setup stopped at ' + stage);}
}
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

async function inspectSetup(directory: string) {
  await assertOfflineEnvironment(); await safeDirectory(directory);
  const files: Record<string, 'present' | 'missing'> = {}, hashes: string[] = [], pinned = new Map<string, Buffer>();
  const fileHashes: Record<string, string | null> = {};
  for (const [key, name] of Object.entries(FILES)) {
    const exists = await exchangeEntryExists(directory, name);
    files[key] = exists ? 'present' : 'missing';
    if (exists) pinned.set(name, await readBoundedExchangeBytes(directory, name));
    fileHashes[name] = exists ? createHash('sha256').update(pinned.get(name)!).digest('hex') : null;
    hashes.push(name, fileHashes[name] ?? 'missing');
  }
  const wallet = files.vault === 'present' ? (await usbVaultOfflineAction({scope: 'hinkal-vault', action: 'status'}, directory)).wallet : null;
  const modes = files.vault === 'present' ? ['resume'] : files.backup === 'present' && files.public === 'missing' && files.account === 'missing' && files.viewing === 'missing'
    ? ['restore'] : Object.values(files).every(value => value === 'missing') ? ['create'] : [];
  for (const [name, bytes] of pinned) if (!bytes.equals(await readBoundedExchangeBytes(directory, name))) throw Error('Setup files changed during inspection.');
  for (const [key, name] of Object.entries(FILES)) if (files[key] === 'missing' && await exchangeEntryExists(directory, name)) throw Error('Setup file appeared during inspection.');
  await assertOfflineEnvironment();
  return {files, fileHashes, wallet, modes, vaultHash: fileHashes[FILES.vault],
    snapshot: createHash('sha256').update(JSON.stringify(hashes)).digest('hex'),
    verified: false, fundingReady: false, transactionAuthorized: false};
}

/** Never replaces a vault, backup, account, request or viewing export. A resume
 * verifies every existing output. Expired/invalid requests remain for recovery,
 * rather than turning a failed operation into fresh authority automatically. */
export async function setupOfflineAction(input: unknown, directory: string) {
  const c = setupCommandSchema.parse(input);
  if (c.action === 'inspect') return {setup: await inspectSetup(directory)};
  const completed: Step[] = []; let stage: Stage = 'preflight';
  try {
    if (c.password !== c.confirmation) throw Error('Passphrases differ.');
    if (c.viewing.enabled && (c.viewing.password !== c.viewing.confirmation || c.viewing.password === c.password)) throw Error('Distinct viewing passphrase required.');
    const before = await inspectSetup(directory);
    if (before.snapshot !== c.snapshot || !before.modes.includes(c.mode)) throw Error('Setup files changed. Inspect again.');
    stage = 'wallet';
    if (c.mode !== 'resume') await usbVaultOfflineAction({scope: 'hinkal-vault', action: c.mode, password: c.password,
      consent: true, ...(c.mode === 'create' ? {confirmation: c.confirmation} : {})}, directory);
    const checked = await usbVaultOfflineAction({scope: 'hinkal-vault', action: 'check', password: c.password}, directory);
    if (!checked.wallet) throw Error('Wallet unavailable.');
    const vaultBytes = await readBoundedExchangeBytes(directory, FILES.vault);
    if (c.mode === 'resume' && createHash('sha256').update(vaultBytes).digest('hex') !== before.vaultHash) throw Error('Reviewed wallet changed.');
    const unchanged = async () => {
      await assertOfflineEnvironment();
      if (!vaultBytes.equals(await readBoundedExchangeBytes(directory, FILES.vault))) throw Error('Wallet changed.');
    };
    completed.push({stage, state: 'verified'});
    stage = 'public-identity';
    // A previous interruption may have saved the vault before its public file.
    // Complete only the missing output, from the now verified encrypted vault.
    if (!await exchangeEntryExists(directory, FILES.public)) {
      await unchanged(); await writeBoundedExchangeBytesNoReplace(directory, FILES.public, encoded(checked.wallet));
    }
    const publicBytes = await readBoundedExchangeBytes(directory, FILES.public);
    const publicValue = parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true}).decode(publicBytes), 32768);
    // Compare canonical content without assuming externally written key order.
    const canonical = (value: unknown): string => JSON.stringify(value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
    if (canonical(publicValue) !== canonical(checked.wallet)) throw Error('Public identity differs.');
    await unchanged(); completed.push({stage, state: 'verified'});
    stage = 'backup';
    if (!await exchangeEntryExists(directory, FILES.backup)) await usbVaultOfflineAction({scope: 'hinkal-vault', action: 'backup', password: c.password}, directory);
    await usbVaultOfflineAction({scope: 'hinkal-vault', action: 'check-backup', password: c.password}, directory);
    await unchanged(); completed.push({stage, state: 'verified'});
    const guard = createUsbVerifiedBackupGuard(directory, c.password);
    stage = 'hinkal-account';
    if (!await exchangeEntryExists(directory, FILES.account)) {
      if (!await exchangeEntryExists(directory, FILES.enrollmentRequest)) await hinkalEnrollmentOfflineAction({scope: 'hinkal-enrollment', action: 'prepare'}, directory);
      const prepared = await hinkalEnrollmentOfflineAction({scope: 'hinkal-enrollment', action: 'inspect'}, directory);
      const fingerprint = prepared.inspection?.review.fingerprint;
      if (!fingerprint) throw Error('Enrollment review unavailable.');
      await unchanged();
      await hinkalEnrollmentOfflineAction({scope: 'hinkal-enrollment', action: 'enroll', fingerprint, consent: true, password: c.password}, directory, guard);
    }
    await hinkalEnrollmentOfflineAction({scope: 'hinkal-enrollment', action: 'account'}, directory);
    await unchanged(); completed.push({stage, state: 'verified'});
    stage = 'viewing-access';
    if (c.viewing.enabled && !await exchangeEntryExists(directory, FILES.viewing)) {
      if (!await exchangeEntryExists(directory, FILES.viewingRequest)) await hinkalViewingOfflineAction({scope: 'hinkal-viewing', action: 'prepare'}, directory);
      const prepared = await hinkalViewingOfflineAction({scope: 'hinkal-viewing', action: 'inspect'}, directory);
      const fingerprint = prepared.inspection?.review.fingerprint;
      if (!fingerprint) throw Error('Viewing review unavailable.');
      await unchanged();
      await hinkalViewingOfflineAction({scope: 'hinkal-viewing', action: 'export', fingerprint, consent: true,
        password: c.password, viewingPassword: c.viewing.password}, directory, guard);
    }
    const hasViewing = await exchangeEntryExists(directory, FILES.viewing);
    if (hasViewing) {
      await hinkalViewingOfflineAction({scope: 'hinkal-viewing', action: 'verify'}, directory);
      await unchanged(); completed.push({stage, state: 'verified'});
    }
    stage = 'final-verification';
    const verified = new Map<string, Buffer>([[FILES.vault, vaultBytes], [FILES.public, publicBytes]]);
    const pinVerified = async (name: string, verify: () => Promise<unknown>) => {
      const bytes = await readBoundedExchangeBytes(directory, name);
      await verify();
      if (!bytes.equals(await readBoundedExchangeBytes(directory, name))) throw Error('Verified output changed.');
      verified.set(name, bytes);
    };
    await pinVerified(FILES.backup, () => guard(vaultBytes)); await unchanged();
    await pinVerified(FILES.account, () => hinkalEnrollmentOfflineAction({scope: 'hinkal-enrollment', action: 'account'}, directory));
    if (hasViewing) await pinVerified(FILES.viewing, () => hinkalViewingOfflineAction({scope: 'hinkal-viewing', action: 'verify'}, directory));
    await unchanged();
    const final = await inspectSetup(directory);
    // The public summary must describe the exact verified set, not a new set
    // swapped in between verification and the final inventory read.
    for (const [name, bytes] of verified) {
      if (final.fileHashes[name] !== createHash('sha256').update(bytes).digest('hex')) throw Error('Final inventory differs from verified output.');
    }
    if (!hasViewing && final.files.viewing !== 'missing') throw Error('Unverified viewing output appeared.');
    return {setup: {...final, completed, verified: true, viewingPassphraseTested: false,
      separateDeviceRestoreTested: false}, message: 'Offline setup verified. Copy the encrypted backup to separate storage and test recovery. No transaction or spending approval was created.'};
  } catch {throw new SetupStageError(stage, [...completed]);}
  finally {
    // JS strings cannot be reliably wiped; release references and let this
    // one-command broker exit. Each isolated secret worker already exited.
    c.password = ''; c.confirmation = '';
    if (c.viewing.enabled) {c.viewing.password = ''; c.viewing.confirmation = '';}
  }
}

export function setupFailure(error: SetupStageError) {
  return {ok: false, setup: {verified: false, completed: error.completed, stoppedAt: error.stage, fundingReady: false},
    error: 'Setup stopped at ' + error.stage + '. Existing files were preserved. Inspect and resume; expired or mismatched files need recovery review. Nothing was retried automatically.'};
}
