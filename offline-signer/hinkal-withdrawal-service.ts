import {getAddress} from 'ethers';
import {z} from 'zod';
import {HINKAL_RELEASE_POLICY} from '../core/hinkal-release-policy';
import type {HinkalWithdrawalPolicy} from '../core/hinkal-withdrawal-review';
import {reviewHinkalWithdrawalPublicTerms} from '../core/hinkal-withdrawal-public-review';
import {hinkalWithdrawalFingerprint} from '../core/hinkal-withdrawal-protocol';
import {verifyHinkalReturnedSignature} from '../core/hinkal-returned-signature';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists, readBoundedExchangeBytes, writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {parseHinkalAccountBytes, parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {parseIsolatedHinkalWithdrawal, signIsolatedHinkalWithdrawal} from './hinkal-withdrawal-isolation';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';
import {offlineHinkalProofAction} from './hinkal-proof-service';

const schema = z.discriminatedUnion('action', [
  z.object({scope: z.literal('hinkal-withdrawal'), action: z.literal('inspect')}).strict(),
  z.object({scope: z.literal('hinkal-withdrawal'), action: z.literal('sign'), password: z.string().max(256),
    fingerprint: z.string().regex(/^0x[0-9a-f]{64}$/), consent: z.literal(true)}).strict(),
]);
export const HINKAL_WITHDRAWAL_FILES = Object.freeze({request: 'unsigned-hinkal-withdrawal.json', response: 'signed-hinkal-withdrawal.json'});
export type HinkalWithdrawalRuntime = {node: string; enrollmentParser: string; parser: string; worker: string};
const runtime: HinkalWithdrawalRuntime = {node: '/opt/drivekey/node/bin/node',
  enrollmentParser: '/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs',
  parser: '/opt/drivekey/drivekey-hinkal-withdrawal-public-parser.cjs', worker: '/opt/drivekey/drivekey-hinkal-withdrawal-key-worker.cjs'};

export async function hinkalWithdrawalOfflineAction(input: unknown, directory: string, backupGuard?: UsbVerifiedBackupGuard) {
  if (!HINKAL_RELEASE_POLICY) throw Error('Hinkal withdrawal signing policy is not accepted.');
  return offlineHinkalProofAction(input,directory,backupGuard);
}

/** Compile-time synthetic harness entry; imported media cannot select policy or workers. */
export async function hinkalWithdrawalOfflineActionWithPolicy(input: unknown, directory: string, policy: HinkalWithdrawalPolicy,
  rt: HinkalWithdrawalRuntime, backupGuard?: UsbVerifiedBackupGuard) {
  const c = schema.parse(input); await assertOfflineEnvironment();
  const names = [HINKAL_WITHDRAWAL_FILES.request, 'hinkal-account.json', 'vault-multi-encrypted.json'];
  const readInputs = () => Promise.all(names.map(name => readBoundedExchangeBytes(directory, name)));
  const [requestBytes, accountBytes, vaultBytes] = await readInputs();
  const request = await parseIsolatedHinkalWithdrawal(rt.node, rt.parser, requestBytes);
  const {account} = await parseHinkalAccountBytes(rt.node, rt.enrollmentParser, accountBytes);
  const vault = await parseHinkalEncryptedVaultBytes(rt.node, rt.enrollmentParser, vaultBytes);
  if (request.owner !== account.owner || request.deviceId !== account.deviceId || request.owner !== getAddress(vault.public.evmAddress) ||
    request.deviceId !== vault.public.deviceId) throw Error('Withdrawal belongs to another wallet or Hinkal account.');
  const unchanged = async () => {
    const current = await readInputs();
    if (![requestBytes, accountBytes, vaultBytes].every((bytes, i) => bytes.equals(current[i]))) throw Error('Withdrawal changed during approval.');
  };
  const review = reviewHinkalWithdrawalPublicTerms(request, policy); await unchanged();
  const exists = await exchangeEntryExists(directory, HINKAL_WITHDRAWAL_FILES.response);
  if (c.action === 'inspect') return {inspection: {state: exists ? 'existing-response' : 'ready', canSign: !exists&&request.version===2, review,
    message: request.version===1?'Legacy v1 is read-only. Signing requires a v2 selected-note ceiling.':exists ? 'Reconcile the existing withdrawal response before another approval.' :
      'Review the public recipient, amount and fees. The isolated signer independently checks owned notes before signing.'}};
  if(request.version!==2)throw Error('Legacy Hinkal requests are read-only; signing requires gross-protected v2.');
  if (exists) throw Error('Existing withdrawal response will not be replaced.');
  if (c.fingerprint !== review.fingerprint) throw Error('Withdrawal changed since review.');
  await backupGuard?.(vaultBytes); await unchanged(); await assertOfflineEnvironment();
  const response = await signIsolatedHinkalWithdrawal(rt.node, rt.worker, request, vault, c.fingerprint, c.password,
    {enrolledSpendingPublicKey: account.spendingPublicKey, acceptedProviderSigner: policy.enclaveSigner});
  await verifyHinkalReturnedSignature(response, request, hinkalWithdrawalFingerprint(request), account.spendingPublicKey, policy.enclaveSigner);
  await assertOfflineEnvironment(); await unchanged(); reviewHinkalWithdrawalPublicTerms(request, policy);
  await backupGuard?.(vaultBytes);
  await assertOfflineEnvironment(); await unchanged(); reviewHinkalWithdrawalPublicTerms(request, policy);
  await writeBoundedExchangeBytesNoReplace(directory, HINKAL_WITHDRAWAL_FILES.response, Buffer.from(JSON.stringify(response, null, 2) + '\n'));
  return {fingerprint: review.fingerprint, responseFile: HINKAL_WITHDRAWAL_FILES.response,
    message: 'Verified withdrawal signature saved. Return online to generate proofs, submit explicitly and verify delivery. No funds were sent here.'};
}
