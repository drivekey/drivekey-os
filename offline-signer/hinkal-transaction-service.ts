import {getAddress} from 'ethers';
import {z} from 'zod';
import {HINKAL_RELEASE_POLICY, type HinkalReleasePolicy} from '../core/hinkal-release-policy';
import {reviewHinkalPublicTerms} from '../core/hinkal-public-review';
import {verifyEnrolledHinkalPayment, verifyEnrolledHinkalSwap} from '../core/hinkal-enrolled-response';
import {assertOfflineEnvironment} from './environment';
import {exchangeEntryExists, readBoundedExchangeBytes, writeBoundedExchangeBytesNoReplace} from './exchange-bytes';
import {parseHinkalAccountBytes, parseHinkalEncryptedVaultBytes} from './hinkal-enrollment-isolation';
import {parseIsolatedHinkalPayment, signIsolatedHinkalPayment} from './hinkal-payment-isolation';
import {parseIsolatedHinkalSwap, signIsolatedHinkalSwap} from './hinkal-swap-isolation';
import {HINKAL_EXCHANGE_FILES, hinkalPreviewOfflineAction} from './hinkal-preview-service';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';
import {offlineHinkalProofAction} from './hinkal-proof-service';

const base = {scope: z.enum(['hinkal-payment', 'hinkal-swap'])};
const schema = z.discriminatedUnion('action', [z.object({...base, action: z.literal('inspect')}).strict(),
  z.object({...base, action: z.literal('sign'), password: z.string().max(256), fingerprint: z.string().regex(/^0x[0-9a-f]{64}$/), consent: z.literal(true)}).strict()]);
export type HinkalServiceRuntime = {node: string; enrollmentParser: string; paymentParser: string; swapParser: string; paymentWorker: string; swapWorker: string};
const runtime: HinkalServiceRuntime = {node: '/opt/drivekey/node/bin/node', enrollmentParser: '/opt/drivekey/drivekey-hinkal-enrollment-public-parser.cjs',
  paymentParser: '/opt/drivekey/drivekey-hinkal-payment-public-parser.cjs', swapParser: '/opt/drivekey/drivekey-hinkal-swap-public-parser.cjs',
  paymentWorker: '/opt/drivekey/drivekey-hinkal-payment-key-worker.cjs', swapWorker: '/opt/drivekey/drivekey-hinkal-swap-key-worker.cjs'};

export async function hinkalOfflineAction(input: unknown, directory: string, backupGuard?: UsbVerifiedBackupGuard) {
  if (!HINKAL_RELEASE_POLICY) {
    const c = schema.parse(input);
    if (c.action === 'inspect') return hinkalPreviewOfflineAction(input, directory);
    throw Error('Hinkal production signing policy is not accepted.');
  }
  return offlineHinkalProofAction(input,directory,backupGuard);
}
/** Explicit compile-time synthetic harness entry. Runtime/policy never come from media. */
export async function hinkalOfflineActionWithPolicy(input: unknown, directory: string, policy: HinkalReleasePolicy, rt: HinkalServiceRuntime, backupGuard?: UsbVerifiedBackupGuard) {
  const c = schema.parse(input); await assertOfflineEnvironment();
  const payment = c.scope === 'hinkal-payment', kind = payment ? 'payment' : 'swap', files = HINKAL_EXCHANGE_FILES[kind];
  const [requestBytes, accountBytes, vaultBytes] = await Promise.all([
    readBoundedExchangeBytes(directory, files.request), readBoundedExchangeBytes(directory, 'hinkal-account.json'),
    readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json')]);
  const request = payment ? await parseIsolatedHinkalPayment(rt.node, rt.paymentParser, requestBytes) :
    await parseIsolatedHinkalSwap(rt.node, rt.swapParser, requestBytes);
  const {account} = await parseHinkalAccountBytes(rt.node, rt.enrollmentParser, accountBytes);
  const vault = await parseHinkalEncryptedVaultBytes(rt.node, rt.enrollmentParser, vaultBytes);
  if (request.owner !== account.owner || request.deviceId !== account.deviceId ||
      request.owner !== getAddress(vault.public.evmAddress) || request.deviceId !== vault.public.deviceId) throw Error('Request belongs to another vault or Hinkal account.');
  const unchanged = async () => {
    const current = await Promise.all([readBoundedExchangeBytes(directory, files.request), readBoundedExchangeBytes(directory, 'hinkal-account.json'), readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json')]);
    if (!requestBytes.equals(current[0]) || !accountBytes.equals(current[1]) || !vaultBytes.equals(current[2])) throw Error('Request changed during Hinkal approval.');
  };
  const review = await reviewHinkalPublicTerms(kind, request, policy); await unchanged();
  const existing = await exchangeEntryExists(directory, files.response);
  if (c.action === 'inspect') return {inspection: {state: existing ? 'existing-response' : 'ready', canSign: !existing&&request.version===2, review,
    message: request.version===1?'Legacy v1 is read-only. Signing requires a v2 selected-note ceiling.':existing ? 'An existing response must be reconciled online. It will not be replaced.' : 'Review these exact terms. The isolated signer verifies note ownership before creating a signature.'}};
  if(request.version!==2)throw Error('Legacy Hinkal requests are read-only; signing requires gross-protected v2.');
  if (existing) throw Error('Existing file will not be overwritten. Reconcile the Hinkal response before another approval.');
  if (c.fingerprint !== review.fingerprint) throw Error('Request changed since Hinkal review.');
  await backupGuard?.(vaultBytes); await unchanged(); await assertOfflineEnvironment();
  const signed = payment ? await signIsolatedHinkalPayment(rt.node, rt.paymentWorker, request, vault, c.fingerprint, c.password,
    {enrolledSpendingPublicKey: account.spendingPublicKey, acceptedProviderSigner: policy.payment.enclaveSigner}) :
    await signIsolatedHinkalSwap(rt.node, rt.swapWorker, request, vault, c.fingerprint, c.password);
  const verified = payment ? await verifyEnrolledHinkalPayment(signed, request, account, policy.payment.enclaveSigner) :
    await verifyEnrolledHinkalSwap(signed, request, account, policy.swap.enclaveSigner);
  await assertOfflineEnvironment(); const finalReview=await reviewHinkalPublicTerms(kind, request, policy); await unchanged();
  if(Date.now()<request.intent.createdAtMs||Date.now()>=Date.parse(finalReview.expiresAt))throw Error('Hinkal approval expired before publication.');
  await backupGuard?.(vaultBytes);
  await assertOfflineEnvironment(); const publicationReview=await reviewHinkalPublicTerms(kind, request, policy); await unchanged();
  if(Date.now()<request.intent.createdAtMs||Date.now()>=Date.parse(publicationReview.expiresAt))throw Error('Hinkal approval expired before publication.');
  await writeBoundedExchangeBytesNoReplace(directory, files.response, Buffer.from(JSON.stringify(verified.response, null, 2) + '\n'));
  return {fingerprint: review.fingerprint, responseFile: files.response,
    message: 'Verified Hinkal signature saved. Return online to submit once and verify settlement; no funds were sent here.'};
}
