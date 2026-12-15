// USB-only broker. Secret work is fixed isolated IPC; all publication is exclusive.
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {getAddress, Transaction} from 'ethers';
import {assertOfflineEnvironment} from './environment';
import {readBoundedExchangeBytes, writeBoundedExchangeBytesNoReplace, exchangeEntryExists} from './exchange-bytes';
import {parseUsbVault} from './usb-vault-isolation';
import {parseCctpDirectRequestBytes, parseCctpDirectAuxiliaryRequestBytes, isolatedCctpDirectResponse, isolatedCctpDirectAuxiliary} from './cctp-direct-isolation';
import {validateCctpDirectRequest, verifyCctpDirectResponse, canonicalCctpDirectJson, type CctpDirectRequest} from '../core/cctp-direct-protocol';
import {validateCctpDirectAuxiliaryRequest, verifyCctpDirectAuxiliaryResponse, cctpDirectAuxiliaryReview} from '../core/cctp-direct-auxiliary-protocol';
import type {UsbVerifiedBackupGuard} from './usb-backup-guard';
import {CCTP_DIRECT as C} from '../core/cctp-direct-constants';
import {parseCctpDirectMessage} from '../core/cctp-direct-message';
import {cctpCanonicalAta} from '../core/cctp-direct-instructions';
const approval = {password: z.string().max(256), fingerprint: z.string().regex(/^0x[0-9a-f]{64}$/), consent: z.literal(true)};
const command = z.discriminatedUnion('action', [z.object({action: z.literal('inspect')}).strict(), z.object({action: z.literal('sign'), ...approval}).strict(), z.object({action: z.literal('inspect-auxiliary')}).strict(), z.object({action: z.literal('derive-auxiliary'), ...approval}).strict()]);
export const CCTP_DIRECT_EXCHANGE_FILES = Object.freeze({request: 'unsigned-cctp-direct-request.json', response: 'signed-cctp-direct-response.json', auxiliaryRequest: 'cctp-direct-auxiliary-request.json', auxiliaryResponse: 'cctp-direct-auxiliary-public.json'});
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
function nonceMarker(r: CctpDirectRequest) {const scope = r.network === 'ethereum' ? ['ethereum', getAddress(r.from).toLowerCase(), Transaction.from(r.unsignedTransaction).nonce] : ['solana', r.from, r.nonceAccount, r.nonceValue]; return 'cctp-direct-nonce-' + createHash('sha256').update(canonicalCctpDirectJson(scope)).digest('hex') + '.json';}
export function cctpDirectUsbReview(r:CctpDirectRequest){
  const receive=r.action==='receive',sourceEthereum=receive?r.network==='solana':r.network==='ethereum';
  const parsed=r.attestedMessage?parseCctpDirectMessage(r.attestedMessage):r.sourceMessage?parseCctpDirectMessage(r.sourceMessage):null;
  const common={operation:r.action,network:r.network,routeId:r.routeId,requestId:r.requestId,sourceOwner:r.sourceOwner,signer:r.from,
    recipientOwner:r.recipientOwner,sourceChain:sourceEthereum?'Ethereum mainnet / domain 0':'Solana mainnet / domain 5',
    destinationChain:sourceEthereum?'Solana mainnet / domain 5':'Ethereum mainnet / domain 0',asset:'USDC',decimals:6,
    canonicalUsdcBaseUnits:r.amount,protocolMaximumFeeBaseUnits:'0',minimumFinality:2000,destinationCaller:'zero',
    expiresAt:r.expiresAt,fingerprint:r.fingerprint,
    recipientTokenAccount:sourceEthereum?cctpCanonicalAta(r.recipientOwner):r.recipientOwner,
    circleMessageHash:parsed?.messageHash??'No burn message in this permission step',circleNonce:parsed?.nonce??'Not assigned',
    circleExpiryBlock:parsed?.expirationBlock??'Not applicable',
    attesterThreshold:r.attesters?String(r.attesters.threshold):'Not applicable before burn',
    enabledAttesters:r.attesters?r.attesters.enabled.join(', '):'Not applicable before burn',
    chainRootAuthenticated:false,fundingReady:false,
    warning:'Review every source, recipient, canonical token, permission and cost. Online paired deployment, attester and fee preflight is required. Media fields do not authenticate a chain root. Application expiry cannot revoke signed bytes.'};
  if(r.network==='ethereum'){
    const tx=Transaction.from(r.unsignedTransaction);
    return{...common,chainId:1,canonicalToken:C.ethereumUsdc,transactionTo:tx.to!,transactionValueWei:tx.value.toString(),
      approvedSpender:r.action==='approval'||r.action==='revoke'?C.ethereumMessenger:'No new token permission',
      approvedAmountBaseUnits:r.action==='approval'?r.amount:'0',transactionNonce:String(tx.nonce),gasLimit:tx.gasLimit.toString(),
      maximumFeePerGasWei:tx.maxFeePerGas!.toString(),maximumPriorityFeePerGasWei:tx.maxPriorityFeePerGas!.toString(),
      maximumNetworkFeeWei:(tx.gasLimit*tx.maxFeePerGas!).toString()};
  }
  return{...common,genesisHash:r.genesisHash,canonicalToken:C.solanaUsdc,tokenProgram:C.tokenProgram,
    messengerProgram:C.solanaMessenger,transmitterProgram:C.solanaTransmitter,transactionVersion:1,
    nonceAccount:r.nonceAccount,nonceValue:r.nonceValue,nonceAuthority:r.nonceAuthority,
    eventAccount:r.auxiliaryPublicKey??'No source event signer for receive',configuredFeeRecipient:r.feeRecipientOwner??'Not applicable for burn',
    maximumNetworkFeeLamports:r.maximumFeeLamports,priorityFeeLamports:r.priorityFeeLamports,maximumRentLamports:r.maximumRentLamports,
    computeUnitLimit:r.computeUnitLimit,loadedAccountsDataSizeLimit:r.loadedAccountsDataSizeLimit};
}
const review=cctpDirectUsbReview;
export async function cctpDirectOfflineAction(input: unknown, directory: string, backupGuard: UsbVerifiedBackupGuard) {
  const c = command.parse(input), auxiliary = c.action === 'inspect-auxiliary' || c.action === 'derive-auxiliary', inspecting = c.action === 'inspect' || c.action === 'inspect-auxiliary'; await assertOfflineEnvironment();
  const requestName = auxiliary ? CCTP_DIRECT_EXCHANGE_FILES.auxiliaryRequest : CCTP_DIRECT_EXCHANGE_FILES.request, responseName = auxiliary ? CCTP_DIRECT_EXCHANGE_FILES.auxiliaryResponse : CCTP_DIRECT_EXCHANGE_FILES.response, requestBytes = await readBoundedExchangeBytes(directory, requestName), vaultBytes = await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json');
  const r = auxiliary ? await parseCctpDirectAuxiliaryRequestBytes(requestBytes) : await parseCctpDirectRequestBytes(requestBytes), vault = await parseUsbVault(vaultBytes);
  if (r.deviceId !== vault.public.deviceId || (r.network === 'ethereum' ? getAddress(r.from) !== getAddress(vault.public.evmAddress) : r.from !== vault.public.solanaAddress)) throw Error('CCTP request belongs to a different encrypted wallet.');
  const validate = () => auxiliary ? validateCctpDirectAuxiliaryRequest(r, Date.now(), !inspecting) : validateCctpDirectRequest(r, Date.now(), !inspecting), pinned = new Map<string, Buffer>();
  const unchanged = async () => {if (!requestBytes.equals(await readBoundedExchangeBytes(directory, requestName)) || !vaultBytes.equals(await readBoundedExchangeBytes(directory, 'vault-multi-encrypted.json'))) throw Error('CCTP request or encrypted wallet changed during review.'); for (const [name, snapshot] of pinned) if (!snapshot.equals(await readBoundedExchangeBytes(directory, name))) throw Error('CCTP attempt or archived response changed during signing/publication.'); validate();};
  await unchanged();
  if (inspecting) return {inspection: {state: Date.now() >= Date.parse(r.expiresAt) ? 'expired' : 'review-required', canSign: Date.now() < Date.parse(r.expiresAt), review: auxiliary ? cctpDirectAuxiliaryReview(validateCctpDirectAuxiliaryRequest(r, Date.now(), false)) : review(validateCctpDirectRequest(r, Date.now(), false)), verifiedBackupRequiredBeforeKey: true, message: 'Nothing has been signed or derived. Review the complete fingerprint and exact wallet context.'}};
  if (!('fingerprint' in c) || c.fingerprint !== r.fingerprint || typeof backupGuard !== 'function') throw Error('Exact CCTP fingerprint, consent and mandatory verified-backup guard required.');
  const id = r.requestId.toLowerCase(), attemptName = 'cctp-direct-' + (auxiliary ? 'auxiliary' : 'sign') + '-attempt-' + id + '.json', archiveName = 'cctp-direct-' + (auxiliary ? 'auxiliary' : 'signed') + '-response-' + id + '.json', nonceName = auxiliary ? null : nonceMarker(validateCctpDirectRequest(r));
  for (const filename of [responseName, archiveName, attemptName, ...(nonceName ? [nonceName] : [])]) if (await exchangeEntryExists(directory, filename)) throw Error('CCTP response or prior attempt already exists. Preserve all records and reconcile; no automatic overwrite or retry.');
  await backupGuard(vaultBytes); await unchanged(); await assertOfflineEnvironment();
  const intent = {version: 1, kind: 'cctp-direct-reserved-attempt', operation: auxiliary ? 'derive-auxiliary' : 'sign', state: 'reserved-before-key', request: r, automaticRetry: false};
  const intentBytes = bytes(intent); await writeBoundedExchangeBytesNoReplace(directory, attemptName, intentBytes); pinned.set(attemptName, intentBytes); if (nonceName) {await writeBoundedExchangeBytesNoReplace(directory, nonceName, intentBytes); pinned.set(nonceName, intentBytes);}
  // The durable attempt/nonce claim is committed BEFORE a key can be invoked.
  // Any subsequent error preserves that unknown-attempt hold for reconciliation.
  await backupGuard(vaultBytes); await unchanged(); await assertOfflineEnvironment();
  const result = auxiliary ? await isolatedCctpDirectAuxiliary(r, vault, c.fingerprint, c.password) : await isolatedCctpDirectResponse(r, vault, c.fingerprint, c.password);
  await assertOfflineEnvironment(); await unchanged();
  const response = auxiliary ? verifyCctpDirectAuxiliaryResponse(result, r, vault.public) : verifyCctpDirectResponse(result, r, vault.public), output = bytes(response);
  const publish = async (filename: string) => {await backupGuard(vaultBytes); await assertOfflineEnvironment(); await unchanged(); await writeBoundedExchangeBytesNoReplace(directory, filename, output); pinned.set(filename, output);};
  await publish(archiveName); await publish(responseName);
  return {requestId: r.requestId, ...(auxiliary ? {auxiliaryPublicKey: verifyCctpDirectAuxiliaryResponse(response, r, vault.public).auxiliaryPublicKey, financialTransactionSigned: false} : {hash: verifyCctpDirectResponse(response, r, vault.public).transactionHash}), message: auxiliary ? 'Public CCTP event account saved with an immutable review archive. No financial transaction signed or funds sent.' : 'Exact CCTP signed response and immutable archive saved. No funds sent.'};
}
