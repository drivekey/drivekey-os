// The stick names a refusal of a Robinhood Chain transfer with one fixed sentence from a closed list.
// Broker path under test: request file -> parser (in-process stand-in for the sandboxed worker, same four lines) ->
// refusal frame -> service -> safeCombinedUsbError. The sandbox itself has its own VM run.
import {beforeAll, describe, it, expect, vi} from 'vitest';
import {Transaction, Interface, parseEther} from 'ethers';
import {createMultiVault} from '../offline-signer/multi-vault-primitives';
import {buildRhTransfer, validateRhTransfer, rhTransferFingerprint, RhTransferRefusal, RH_REFUSAL_REASONS, RH_TRANSFER_TTL, type RhRefusalReason, type RhTransferRequest} from '../core/robinhood-transfer-protocol';
import {ROBINHOOD_USDG_IDENTITY} from '../core/robinhood-proxy-identity';
import {encodeRhTransferRequestFrame, encodeRhTransferRefusalFrame, decodeRhTransferRefusalFrame} from '../offline-signer/robinhood-transfer-boundary-codec';
import {parseStrictPublicJson} from '../core/strict-public-json';

const files = new Map<string, Buffer>();
vi.mock('../offline-signer/environment', async original => ({...await original<object>(), assertOfflineEnvironment: async () => undefined}));
vi.mock('../offline-signer/exchange-bytes', async original => ({...await original<object>(), readBoundedExchangeBytes: async (_: string, name: string) => {
  const bytes = files.get(name); if (!bytes) throw Object.assign(Error('missing'), {code: 'ENOENT'}); return Buffer.from(bytes);
}}));
vi.mock('../offline-signer/usb-vault-isolation', async original => ({...await original<object>(), parseUsbVault: async (bytes: Buffer) => JSON.parse(bytes.toString('utf8'))}));
vi.mock('../offline-signer/sandbox-process', async original => ({...await original<object>(), runSandbox: async (program: {program: string}, input: Buffer) => {
  if (!program.program.endsWith('drivekey-robinhood-transfer-public-parser.cjs')) throw Error('The key worker must not start for a refused request.');
  const value = parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(input), 32768);
  try {return encodeRhTransferRequestFrame(validateRhTransfer(value, Date.now(), false));}
  catch (error) {if (!(error instanceof RhTransferRefusal)) throw Error('Public Robinhood transfer input rejected.'); return encodeRhTransferRefusalFrame(error.reason);}
}}));

const password = 'Synthetic Robinhood refusal fixture only', recipient = '0x00000000000000000000000000000000000000A1';
let vault: Awaited<ReturnType<typeof createMultiVault>>, other: typeof vault;
beforeAll(async () => {vault = await createMultiVault(password); other = await createMultiVault(password);}, 30000);
const usdg = ROBINHOOD_USDG_IDENTITY;
function request(asset: 'ETH' | 'USDG', change: Partial<Parameters<typeof buildRhTransfer>[0]> = {}) {
  return buildRhTransfer({asset, deviceId: vault.public.deviceId, from: vault.public.evmAddress, recipient, amount: asset === 'USDG' ? 1_500_000n : parseEther('0.001'), nonce: 7,
    gasLimit: asset === 'ETH' ? 60_000n : 150_000n, maxFeePerGas: 200_000_000n, maxPriorityFeePerGas: 0n,
    identity: asset === 'USDG' ? {proxyCodeHash: usdg.proxyCodeHash, implementation: usdg.implementation, implementationCodeHash: usdg.implementationCodeHash} : undefined, ...change});
}
const refingerprint = (r: Record<string, unknown>) => {const {fingerprint: _, ...body} = r; return {...body, fingerprint: rhTransferFingerprint(body as never)};};
const withTx = (r: RhTransferRequest, change: Record<string, unknown>) => refingerprint({...r, unsignedTransaction: Transaction.from({...Transaction.from(r.unsignedTransaction).toJSON(), ...change}).unsignedSerialized});
const approve = new Interface(['function approve(address,uint256)']).encodeFunctionData('approve', [recipient, 1_500_000n]);

/** One request per reason; each differs from a request the stick signs in the named respect only. */
const cases: Record<RhRefusalReason, () => {file: unknown; action: 'inspect' | 'sign'}> = {
  'wrong-network': () => ({file: refingerprint({...withTx(request('ETH'), {chainId: 1}), chainId: 1}), action: 'inspect'}),
  'token-mismatch': () => ({file: refingerprint({...request('USDG'), implementation: '0x' + '11'.repeat(20)}), action: 'inspect'}),
  'fee-too-high': () => ({file: withTx(request('ETH'), {maxFeePerGas: '20000000000'}), action: 'inspect'}),
  'expired': () => ({file: request('ETH', {now: Date.now() - RH_TRANSFER_TTL - 1000}), action: 'sign'}),
  'other-wallet': () => ({file: request('ETH', {deviceId: other.public.deviceId, from: other.public.evmAddress}), action: 'inspect'}),
  'not-plain-transfer': () => ({file: withTx(request('USDG'), {data: approve}), action: 'inspect'}),
};
async function stickSays(file: unknown, action: 'inspect' | 'sign') {
  const {robinhoodTransferOfflineAction} = await import('../offline-signer/robinhood-transfer-service'), {safeCombinedUsbError} = await import('../offline-signer/usb-dispatch');
  files.clear(); files.set('unsigned-robinhood-transfer.json', Buffer.from(typeof file === 'string' ? file : JSON.stringify(file))); files.set('vault-multi-encrypted.json', Buffer.from(JSON.stringify(vault)));
  const fingerprint = (file as {fingerprint?: string})?.fingerprint ?? '0x' + '00'.repeat(32);
  const command = action === 'sign' ? {scope: 'robinhood-transfer', action, password, fingerprint, consent: true} : {scope: 'robinhood-transfer', action};
  try {await robinhoodTransferOfflineAction(command, 'unused'); return null;} catch (error) {return safeCombinedUsbError(error);}
}

describe('Robinhood Chain transfer refusal reasons on the stick', () => {
  it('has one case and one fixed sentence per reason in the closed list', async () => {
    const {RH_REFUSAL_TEXT} = await import('../offline-signer/usb-dispatch');
    expect(Object.keys(cases).sort()).toEqual([...RH_REFUSAL_REASONS].sort()); expect(Object.keys(RH_REFUSAL_TEXT).sort()).toEqual([...RH_REFUSAL_REASONS].sort());
    for (const text of Object.values(RH_REFUSAL_TEXT)) {expect(text.length).toBeLessThanOrEqual(160); expect(text).toMatch(/No signed file was written\.$/); expect(text).not.toMatch(/0x[0-9a-fA-F]{8}/);}
    expect(new Set(Object.values(RH_REFUSAL_TEXT)).size).toBe(RH_REFUSAL_REASONS.length);
  });
  it.each([['wrong-network', 'Wrong network.'], ['token-mismatch', 'Token does not match.'], ['fee-too-high', 'Fee too high.'], ['expired', 'Request expired.'],
    ['other-wallet', 'Other wallet.'], ['not-plain-transfer', 'Not a plain transfer.']] as const)('names %s', async (reason, heading) => {
    const {RH_REFUSAL_TEXT} = await import('../offline-signer/usb-dispatch'), {file, action} = cases[reason]();
    const said = await stickSays(file, action);
    expect(said).toBe(RH_REFUSAL_TEXT[reason]); expect(said!.startsWith(heading)).toBe(true);
    // Nothing from the request is shown: no address, hash, amount or identifier of this file.
    for (const [key, value] of Object.entries(file as Record<string, unknown>)) if (typeof value === 'string' && value.length >= 8 && key !== 'kind' && key !== 'network') expect(said).not.toContain(value);
  });
  it('shows the same sentence whatever the error message holds', async () => {
    const {safeCombinedUsbError, RH_REFUSAL_TEXT} = await import('../offline-signer/usb-dispatch');
    expect(safeCombinedUsbError(new RhTransferRefusal('token-mismatch', 'secret 0x' + 'ab'.repeat(20)))).toBe(RH_REFUSAL_TEXT['token-mismatch']);
    const forged = new RhTransferRefusal('expired', 'x'); Object.assign(forged, {reason: 'private injected reason'});
    expect(safeCombinedUsbError(forged)).toMatch(/^Operation stopped\./); expect(safeCombinedUsbError(forged)).not.toContain('private injected reason');
    for (const inherited of ['constructor', 'toString', '__proto__']) {const e = new RhTransferRefusal('expired', 'x'); Object.assign(e, {reason: inherited}); expect(safeCombinedUsbError(e)).toMatch(/^Operation stopped\./);}
    expect(safeCombinedUsbError({name: 'RhTransferRefusal', reason: 'expired', message: 'x'})).toMatch(/^Operation stopped\./);
  });
  it('keeps the general text for everything outside the list', async () => {
    const general = /^Operation stopped\. Preserve all files/;
    expect(await stickSays({...request('ETH'), amount: '2'}, 'inspect')).toMatch(general);                              // fingerprint mismatch
    expect(await stickSays('{not json', 'inspect')).toMatch(general);
    expect(await stickSays(withTx(request('ETH'), {gasLimit: '20999'}), 'inspect')).toMatch(general);                   // gas below a transfer, not a fee ceiling
    expect(await stickSays(refingerprint({...request('ETH'), recipient: vault.public.evmAddress}), 'inspect')).toMatch(general);
    expect(await stickSays({...request('ETH'), extra: 'x'}, 'inspect')).toMatch(general);
  });
  it('an accepted request is still accepted', async () => {expect(await stickSays(request('USDG'), 'inspect')).toBeNull(); expect(await stickSays(request('ETH'), 'inspect')).toBeNull();});
  it('the refusal frame carries an index only and nothing else decodes as one', () => {
    for (const reason of RH_REFUSAL_REASONS) {const frame = encodeRhTransferRefusalFrame(reason); expect(frame).toHaveLength(9); expect(decodeRhTransferRefusalFrame(frame)).toBe(reason);}
    expect(decodeRhTransferRefusalFrame(encodeRhTransferRequestFrame(request('ETH')))).toBeNull();
    for (const index of [0, 7, 255]) expect(decodeRhTransferRefusalFrame(Buffer.concat([Buffer.from('DKRHTFX1'), Buffer.from([index])]))).toBeNull();
    expect(decodeRhTransferRefusalFrame(Buffer.concat([encodeRhTransferRefusalFrame('expired'), Buffer.from([0])]))).toBeNull();
  });
});
