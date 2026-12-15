// Explicit combined product surface. Do not import the broad legacy dispatcher:
// its unrelated route workers are deliberately absent from this USB profile.
import {z} from 'zod';
import {lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {parseStrictPublicJson} from '../core/strict-public-json';
import {safeDirectory} from '../core/files';
import {assertOfflineEnvironment} from './environment';
import {readBoundedExchangeBytes} from './exchange-bytes';
import {parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {usbVaultOfflineAction} from './usb-vault-service';
import {createUsbVerifiedBackupGuard} from './usb-backup-guard';
import {hinkalEnrollmentOfflineAction} from './hinkal-enrollment-service';
import {hinkalViewingOfflineAction} from './hinkal-viewing-service';
import {hinkalRecipientOfflineAction} from './hinkal-recipient-service';
import {hinkalOfflineAction} from './hinkal-transaction-service';
import {hinkalWithdrawalOfflineAction} from './hinkal-withdrawal-service';
import {hinkalUsdcDepositOfflineAction} from './hinkal-usdc-deposit-service';
import {hinkalEthDepositOfflineAction} from './hinkal-eth-deposit-service';
import {offlineOwnedSelfHinkalAction,OwnedSelfOfflineStageError} from './hinkal-owned-self-service';
import {offlineOwnedSelfHinkalTransactionAction} from './hinkal-owned-self-transaction-service';
import {privateProofFailureLabel} from './hinkal-proof-failure';
import {cctpDirectOfflineAction} from './cctp-direct-service';
import {ethNativeOfflineAction} from './eth-native-service';
import {ethTradeOfflineAction} from './eth-trade-service';
import {wethConversionOfflineAction} from './weth-conversion-service';
import {robinhoodTransferOfflineAction} from './robinhood-transfer-service';
import {RhTransferRefusal, type RhRefusalReason} from '../core/robinhood-transfer-protocol';
import {isEthNativeTradeBytes} from './eth-native-isolation';
import {isEthTradeBytes} from './eth-trade-isolation';
import {isLifiTradeBytes} from './lifi-isolation';
import {lifiOfflineAction} from './lifi-service';
import {assertCombinedUsbProfile, USB_PROFILE} from './usb-profile';
import {setupCommandSchema, setupOfflineAction, SetupStageError, setupFailure} from './setup-service';
import {customerEnrollmentCommandSchema, customerEnrollmentOfflineAction} from './customer-enrollment-service';

const password = z.string().max(256), fingerprint = z.string().regex(/^0x[0-9a-f]{64}$/);
const signing = {password, fingerprint, consent: z.literal(true)};
const inspectOrSign = (scope: 'trade' | 'weth-conversion' | 'robinhood-transfer' | 'hinkal-payment' | 'hinkal-swap' | 'hinkal-withdrawal' | 'hinkal-usdc-deposit' | 'hinkal-eth-deposit' | 'cctp-direct' | 'owned-self-hinkal-payment' | 'owned-self-hinkal-withdrawal' | 'owned-self-hinkal-swap' | 'owned-self-hinkal-transaction' | 'owned-self-hinkal-withdrawal-transaction' | 'owned-self-hinkal-swap-transaction') => z.union([
  z.object({scope: z.literal(scope), action: z.literal('inspect')}).strict(),
  z.object({scope: z.literal(scope), action: z.literal('sign'), ...signing}).strict(),
]);
const commands = z.union([
  setupCommandSchema, customerEnrollmentCommandSchema,
  z.object({action: z.literal('dashboard')}).strict(),
  z.object({scope: z.literal('hinkal-vault'), action: z.literal('status')}).strict(),
  z.object({scope: z.literal('hinkal-vault'), action: z.literal('export-public')}).strict(),
  ...(['check', 'backup', 'check-backup'] as const).map(action => z.object({scope: z.literal('hinkal-vault'), action: z.literal(action), password}).strict()),
  z.object({scope: z.literal('hinkal-vault'), action: z.literal('create'), password, confirmation: password, consent: z.literal(true)}).strict(),
  z.object({scope: z.literal('hinkal-vault'), action: z.literal('restore'), password, consent: z.literal(true)}).strict(),
  ...(['prepare', 'inspect', 'account'] as const).map(action => z.object({scope: z.literal('hinkal-enrollment'), action: z.literal(action)}).strict()),
  z.object({scope: z.literal('hinkal-enrollment'), action: z.literal('enroll'), ...signing}).strict(),
  ...(['prepare', 'inspect', 'verify'] as const).map(action => z.object({scope: z.literal('hinkal-viewing'), action: z.literal(action)}).strict()),
  z.object({scope: z.literal('hinkal-viewing'), action: z.literal('export'), ...signing, viewingPassword: z.string().min(12).max(256)}).strict(),
  ...(['prepare','inspect','verify'] as const).map(action=>z.object({scope:z.literal('hinkal-recipient'),action:z.literal(action)}).strict()),
  z.object({scope:z.literal('hinkal-recipient'),action:z.literal('export'),...signing}).strict(),
  inspectOrSign('hinkal-payment'), inspectOrSign('hinkal-swap'), inspectOrSign('hinkal-withdrawal'), inspectOrSign('hinkal-usdc-deposit'), inspectOrSign('hinkal-eth-deposit'), inspectOrSign('cctp-direct'), inspectOrSign('trade'), inspectOrSign('weth-conversion'), inspectOrSign('robinhood-transfer'),
  inspectOrSign('owned-self-hinkal-payment'),inspectOrSign('owned-self-hinkal-withdrawal'),inspectOrSign('owned-self-hinkal-swap'),inspectOrSign('owned-self-hinkal-transaction'),inspectOrSign('owned-self-hinkal-withdrawal-transaction'),
  inspectOrSign('owned-self-hinkal-swap-transaction'),
  ...(['hinkal-payment','hinkal-swap','hinkal-withdrawal','owned-self-hinkal-payment','owned-self-hinkal-withdrawal','owned-self-hinkal-swap','owned-self-hinkal-transaction','owned-self-hinkal-withdrawal-transaction','owned-self-hinkal-swap-transaction'] as const).map(scope=>z.object({scope:z.literal(scope),action:z.literal('recover'),fingerprint,consent:z.literal(true)}).strict()),
  // Explicit, passwordless and never automatic: keeps a complete earlier attempt of another request under done- names.
  ...(['hinkal-eth-deposit','hinkal-usdc-deposit','hinkal-payment','hinkal-swap','hinkal-withdrawal'] as const).map(scope=>z.object({scope:z.literal(scope),action:z.literal('set-aside'),consent:z.literal(true)}).strict()),
  z.object({scope:z.literal('cctp-direct'),action:z.literal('inspect-auxiliary')}).strict(),
  z.object({scope:z.literal('cctp-direct'),action:z.literal('derive-auxiliary'),...signing}).strict(),
]);

export const COMBINED_USB_FILES = Object.freeze(['vault-multi-encrypted.json', 'vault-multi-backup.json', 'wallet-multi-public.json',
  'customer-enrollment-request.json', 'customer-enrollment-approval.json',
  'hinkal-enrollment-request.json', 'hinkal-account.json', 'hinkal-viewing-request.json', 'hinkal-viewing-access.json',
  'hinkal-recipient-request.json','hinkal-private-recipient-binding.json',
  'unsigned-hinkal-payment.json', 'signed-hinkal-payment.json', 'unsigned-hinkal-swap.json', 'signed-hinkal-swap.json',
  'unsigned-hinkal-withdrawal.json', 'signed-hinkal-withdrawal.json',
  'hinkal-local-proof-recovery.json',
  'unsigned-owned-self-hinkal-payment.json','owned-self-hinkal-recovery.json','signed-owned-self-hinkal-payment.json','owned-self-hinkal-local-proof.json','owned-self-hinkal-offline-started.json','owned-self-hinkal-offline-result.json',
  'unsigned-owned-self-hinkal-withdrawal.json','owned-self-hinkal-withdrawal-recovery.json','signed-owned-self-hinkal-withdrawal.json',
  'owned-self-hinkal-withdrawal-local-proof.json','owned-self-hinkal-withdrawal-offline-started.json','owned-self-hinkal-withdrawal-offline-result.json',
  'unsigned-owned-self-hinkal-swap.json','owned-self-hinkal-swap-recovery.json','signed-owned-self-hinkal-swap.json',
  'owned-self-hinkal-swap-local-proof.json','owned-self-hinkal-swap-offline-started.json','owned-self-hinkal-swap-offline-result.json',
  'owned-self-hinkal-transaction-context.json','unsigned-owned-self-hinkal-transaction.json','owned-self-hinkal-transaction-started.json','owned-self-hinkal-transaction-result.json','signed-owned-self-hinkal-transaction.json',
  'owned-self-hinkal-withdrawal-transaction-context.json','unsigned-owned-self-hinkal-withdrawal-transaction.json',
  'owned-self-hinkal-withdrawal-transaction-started.json','owned-self-hinkal-withdrawal-transaction-result.json','signed-owned-self-hinkal-withdrawal-transaction.json',
  'owned-self-hinkal-swap-transaction-context.json','unsigned-owned-self-hinkal-swap-transaction.json',
  'owned-self-hinkal-swap-transaction-started.json','owned-self-hinkal-swap-transaction-result.json','signed-owned-self-hinkal-swap-transaction.json',
  ...(['payment','swap','withdrawal'] as const).flatMap(kind=>['hinkal-'+kind+'-local-proof.json','hinkal-'+kind+'-offline-result.json','hinkal-'+kind+'-offline-started.json']),
  'unsigned-hinkal-usdc-deposit.json', 'signed-hinkal-usdc-deposit.json',
  'unsigned-hinkal-eth-deposit.json', 'signed-hinkal-eth-deposit.json',
  'unsigned-cctp-direct-request.json', 'signed-cctp-direct-response.json', 'cctp-direct-auxiliary-request.json', 'cctp-direct-auxiliary-public.json',
  'unsigned-trade-request.json', 'signed-trade-response.json', 'unsigned-weth-conversion.json', 'signed-weth-conversion.json',
  'unsigned-robinhood-transfer.json', 'signed-robinhood-transfer.json']);

async function combinedUsbDashboard(directory: string) {
  await assertOfflineEnvironment(); await safeDirectory(directory);
  const files = Object.fromEntries(await Promise.all(COMBINED_USB_FILES.map(async name => {
    try {const s = await lstat(join(directory, name)); return [name, s.isFile() && !s.isSymbolicLink() && s.nlink === 1 && s.size > 0 && s.size <= (name==='hinkal-local-proof-recovery.json'?65536:32768) ? 'present' : 'invalid'];}
    catch (error) {return [name, (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable'];}
  })));
  let wallet: {owner: string; deviceId: string} | null = null;
  if (files['vault-multi-encrypted.json'] === 'present') {
    try {
      const bytes = await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json');
      const vault = await parseHinkalEncryptedVaultBytes('/opt/drivekey/node/bin/node', '/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs', bytes);
      if (!bytes.equals(await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json'))) throw Error('Vault changed.');
      wallet = {owner: vault.public.evmAddress, deviceId: vault.public.deviceId};
    } catch {files['vault-multi-encrypted.json'] = 'invalid';}
  }
  await assertOfflineEnvironment();
  return {files, wallet, chainId: 1, utc: new Date().toISOString(), balance: 'Unavailable offline', fundingReady: false};
}

export function decodeCombinedUsbCommand(bytes: Buffer) {
  if (!bytes.length || bytes.length > 65536) throw Error('Invalid USB command size.');
  return commands.parse(parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true}).decode(bytes), 65536));
}

export async function dispatchCombinedUsbCommand(input: unknown, directory: string, installedManifest: unknown) {
  // Profile rejection precedes command processing and every media read.
  assertCombinedUsbProfile(installedManifest);
  const c = decodeCombinedUsbCommand(Buffer.from(JSON.stringify(input)));
  if (!('scope' in c)) return {ok: true, dashboard: {...await combinedUsbDashboard(directory), profile: USB_PROFILE,
    bridgeSupported: false, pilotApprovalSupported: false}};
  if (c.scope === 'setup') {
    try {return {ok: true, ...await setupOfflineAction(c, directory)};}
    catch (error) {if (error instanceof SetupStageError) return setupFailure(error); throw error;}
  }
  if (c.scope === 'customer-enrollment') return {ok: true, ...await customerEnrollmentOfflineAction(c, directory)};
  if (c.scope === 'hinkal-vault') {
    const result = await usbVaultOfflineAction(c, directory);
    if (result.wallet && !('evmAddress' in result.wallet)) throw Error('Unsupported vault profile.');
    return {ok: true, ...result};
  }
  const backupGuard = 'password' in c && ['sign', 'enroll', 'export', 'derive-auxiliary'].includes(c.action) ? createUsbVerifiedBackupGuard(directory, c.password) : undefined;
  if (c.scope === 'hinkal-enrollment') return {ok: true, ...await hinkalEnrollmentOfflineAction(c, directory, backupGuard)};
  if (c.scope === 'hinkal-viewing') return {ok: true, ...await hinkalViewingOfflineAction(c, directory, backupGuard)};
  if (c.scope === 'hinkal-recipient') return {ok:true,...await hinkalRecipientOfflineAction(c,directory,backupGuard)};
  if (c.scope === 'hinkal-payment' || c.scope === 'hinkal-swap') return {ok: true, ...await hinkalOfflineAction(c, directory, backupGuard)};
  if (c.scope === 'hinkal-withdrawal') return {ok: true, ...await hinkalWithdrawalOfflineAction(c, directory, backupGuard)};
  if (c.scope === 'hinkal-usdc-deposit') return {ok: true, ...await hinkalUsdcDepositOfflineAction(c, directory, backupGuard)};
  if (c.scope === 'hinkal-eth-deposit') return {ok: true, ...await hinkalEthDepositOfflineAction(c, directory, backupGuard)};
  if (c.scope === 'owned-self-hinkal-payment' || c.scope === 'owned-self-hinkal-withdrawal' || c.scope === 'owned-self-hinkal-swap') return {ok: true, ...await offlineOwnedSelfHinkalAction(c, directory, backupGuard)};
  if (c.scope === 'owned-self-hinkal-transaction' || c.scope === 'owned-self-hinkal-withdrawal-transaction' || c.scope === 'owned-self-hinkal-swap-transaction') return {ok:true,...await offlineOwnedSelfHinkalTransactionAction(c,directory,backupGuard)};
  if(c.scope==='cctp-direct'){
    const {scope:_,...command}=c;
    // Inspection never invokes this guard. Every secret-bearing CCTP command
    // receives the exact code-selected verified-backup closure above.
    const requiredGuard=backupGuard??(async()=>{throw Error('CCTP verified-backup guard unavailable.');});
    return{ok:true,...await cctpDirectOfflineAction(command,directory,requiredGuard)};
  }
  if (c.scope === 'weth-conversion') return {ok: true, ...await wethConversionOfflineAction(c, directory, backupGuard)};
  if (c.scope === 'robinhood-transfer') return {ok: true, ...await robinhoodTransferOfflineAction(c, directory, backupGuard)};
  if (c.scope === 'trade') {
    await assertOfflineEnvironment(); await safeDirectory(directory);
    const bytes = await readBoundedExchangeBytes(directory, 'unsigned-trade-request.json');
    try {
      // These fixed isolated public parsers independently recognize their exact
      // formats. An error is terminal; there is no generic-call signing fallback.
      if (await isEthNativeTradeBytes(bytes)) return {ok: true, ...await ethNativeOfflineAction(c, directory, bytes, backupGuard)};
      if (await isEthTradeBytes(bytes)) return {ok: true, ...await ethTradeOfflineAction(c, directory, bytes, backupGuard)};
      if (await isLifiTradeBytes(bytes)) return {ok: true, ...await lifiOfflineAction(c, directory, bytes, backupGuard)};
      throw Error('Unsupported Ethereum request. Preserve it; no signature was created.');
    } finally {bytes.fill(0);}
  }
  throw Error('Unsupported combined USB scope.');
}

export const RH_REFUSAL_TEXT: Readonly<Record<RhRefusalReason, string>> = Object.freeze({
  'wrong-network': 'Wrong network. This request is not for Robinhood Chain (chain 4663). No signed file was written.',
  'token-mismatch': 'Token does not match. The token in this request is not the WETH or USDG contract this stick knows. No signed file was written.',
  'fee-too-high': 'Fee too high. The network fee in this request is above the 0.001 ETH limit. No signed file was written.',
  'expired': 'Request expired. Prepare a fresh request online. No signed file was written.',
  'other-wallet': 'Other wallet. This request was prepared for a different wallet. No signed file was written.',
  'not-plain-transfer': 'Not a plain transfer. Only one plain ETH, WETH or USDG transfer can be signed. No signed file was written.',
});
export function safeCombinedUsbError(error: unknown) {
  if(error instanceof OwnedSelfOfflineStageError){
    if(error.stage==='key-preparation')return 'Offline Self key preparation stopped. Preserve all files. No automatic retry was made.';
    if(error.stage==='proof-computation'){const label=privateProofFailureLabel(error.reason);return 'Offline Self proof computation stopped'+(label?' ('+label+')':'')+'. Preserve all files. No automatic retry was made.';}
  }
  // Robinhood Chain transfers only: one fixed sentence per reason in the closed list. No request value and no raw error text.
  if (error instanceof RhTransferRefusal && Object.prototype.hasOwnProperty.call(RH_REFUSAL_TEXT, error.reason)) return RH_REFUSAL_TEXT[error.reason];
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === 'ENOENT') return 'Expected file missing. Preserve the existing USB files.';
  if (code === 'EEXIST') return 'Existing file will not be overwritten. Reconcile it before continuing.';
  if (code === 'ENOSPC') return 'USB storage is full. Preserve the existing files.';
  return 'Operation stopped. Preserve all files; a write may have completed. Inspect before retrying. No automatic retry was made.';
}
