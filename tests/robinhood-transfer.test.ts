// Synthetic protocol, transport and key-core tests for Robinhood Chain transfers. OS boundaries have their own VM run.
import {beforeAll, describe, it, expect} from 'vitest';
import {Transaction, Wallet, Interface, verifyMessage, parseEther} from 'ethers';
import {createMultiVault} from '../offline-signer/multi-vault-primitives';
import {buildRhTransfer, validateRhTransfer, rhTransferFingerprint, rhTransferApproval, rhTransferReview, verifyRhTransferResponse, RH_TRANSFER_TTL, type RhTransferRequest} from '../core/robinhood-transfer-protocol';
import {ROBINHOOD_WETH_IDENTITY, ROBINHOOD_USDG_IDENTITY} from '../core/robinhood-proxy-identity';
import {encodeRhTransferRequestFrame, decodeRhTransferRequestFrame, encodeRhTransferSigningFrame, decodeRhTransferSigningFrame, decodeRhTransferResponseFrame, MAX_RH_TRANSFER_SIGN_FRAME} from '../offline-signer/robinhood-transfer-boundary-codec';
import {signRhTransferFrame} from '../offline-signer/robinhood-transfer-key-core';
import {decodeCombinedUsbCommand, COMBINED_USB_FILES} from '../offline-signer/usb-dispatch';
import {USB_SCOPES} from '../offline-signer/usb-profile';

const password = 'Synthetic Robinhood transfer fixture only', recipient = '0x00000000000000000000000000000000000000A1';
const pins = {WETH: ROBINHOOD_WETH_IDENTITY, USDG: ROBINHOOD_USDG_IDENTITY};
let vault: Awaited<ReturnType<typeof createMultiVault>>, other: typeof vault;
beforeAll(async () => {vault = await createMultiVault(password); other = await createMultiVault(password);}, 30000);
function request(asset: 'ETH' | 'WETH' | 'USDG', change: Partial<Parameters<typeof buildRhTransfer>[0]> = {}) {
  const pin = asset === 'ETH' ? null : pins[asset];
  return buildRhTransfer({asset, deviceId: vault.public.deviceId, from: vault.public.evmAddress, recipient, amount: asset === 'USDG' ? 1_500_000n : parseEther('0.001'), nonce: 7,
    gasLimit: asset === 'ETH' ? 60_000n : 150_000n, maxFeePerGas: 200_000_000n, maxPriorityFeePerGas: 0n,
    identity: pin ? {proxyCodeHash: pin.proxyCodeHash, implementation: pin.implementation, implementationCodeHash: pin.implementationCodeHash} : undefined, ...change});
}
const refingerprint = <T extends RhTransferRequest>(r: T): T => ({...r, fingerprint: rhTransferFingerprint(r)});
const withTx = (r: RhTransferRequest, change: Record<string, unknown>) => refingerprint({...r, unsignedTransaction: Transaction.from({...Transaction.from(r.unsignedTransaction).toJSON(), ...change}).unsignedSerialized});

describe('Robinhood Chain transfer request', () => {
  it.each(['ETH', 'WETH', 'USDG'] as const)('accepts the exact %s transfer and shows every term', asset => {
    const r = request(asset), review = rhTransferReview(r), tx = Transaction.from(r.unsignedTransaction);
    expect(tx.chainId).toBe(4663n); expect(tx.type).toBe(2);
    expect(review.network).toBe('Robinhood Chain / chain 4663'); expect(review.recipient).toBe(recipient); expect(review.asset).toBe(asset);
    expect(review.amount).toBe(asset === 'USDG' ? '1.5 USDG' : '0.001 ' + asset);
    expect(review.maximumFee).toBe(asset === 'ETH' ? '0.000012 ETH' : '0.00003 ETH');
    if (asset === 'ETH') {expect(tx.to).toBe(recipient); expect(tx.data).toBe('0x'); expect(review.tokenContract).toBe('Native ETH'); expect(review.maximumDebit).toBe('0.001012 ETH');}
    else {expect(tx.to).toBe(pins[asset].token); expect(tx.value).toBe(0n); expect(review.tokenContract).toBe(pins[asset].token); expect(review.implementation).toBe(pins[asset].implementation);}
    expect(Object.values(review).every(v => typeof v === 'string' && v.length > 0)).toBe(true);
  });
  it('refuses another chain ID', () => {
    for (const chainId of [1, 46630, 42161]) expect(() => validateRhTransfer(withTx(request('ETH'), {chainId}))).toThrow('Only one plain Robinhood Chain transfer');
    expect(() => validateRhTransfer(refingerprint({...request('ETH'), chainId: 1} as never))).toThrow();
  });
  it('refuses a changed token implementation, proxy code or token address', () => {
    const r = request('USDG') as Extract<RhTransferRequest, {asset: 'USDG'}>;
    expect(() => validateRhTransfer(refingerprint({...r, implementation: '0x' + '11'.repeat(20)}))).toThrow('proxy implementation changed');
    expect(() => validateRhTransfer(refingerprint({...r, implementationCodeHash: '0x' + '22'.repeat(32)}))).toThrow('proxy implementation changed');
    expect(() => validateRhTransfer(refingerprint({...r, proxyCodeHash: '0x' + '33'.repeat(32)}))).toThrow('proxy implementation changed');
    expect(() => validateRhTransfer(refingerprint({...r, token: ROBINHOOD_WETH_IDENTITY.token}))).toThrow('not the pinned USDG');
    expect(() => validateRhTransfer(refingerprint({...r, asset: 'WETH'} as never))).toThrow();
  });
  it('refuses any transaction that is not the reviewed transfer', () => {
    const eth = request('ETH'), usdg = request('USDG'), erc20 = new Interface(['function transfer(address,uint256)', 'function approve(address,uint256)']);
    expect(() => validateRhTransfer(withTx(eth, {value: '2'}))).toThrow('exact reviewed ETH transfer');
    expect(() => validateRhTransfer(withTx(eth, {to: '0x00000000000000000000000000000000000000B2'}))).toThrow('exact reviewed ETH transfer');
    expect(() => validateRhTransfer(withTx(eth, {data: '0x00'}))).toThrow('exact reviewed ETH transfer');
    expect(() => validateRhTransfer(withTx(usdg, {data: erc20.encodeFunctionData('transfer', ['0x00000000000000000000000000000000000000B2', 1_500_000n])}))).toThrow('exact reviewed transfer');
    expect(() => validateRhTransfer(withTx(usdg, {data: erc20.encodeFunctionData('transfer', [recipient, 1_500_001n])}))).toThrow('exact reviewed transfer');
    expect(() => validateRhTransfer(withTx(usdg, {data: erc20.encodeFunctionData('approve', [recipient, 1_500_000n])}))).toThrow('exact reviewed transfer');
    expect(() => validateRhTransfer(withTx(usdg, {value: '1'}))).toThrow('Token contract or recipient mismatch');
    expect(() => validateRhTransfer(withTx(eth, {type: 0, gasPrice: '1', maxFeePerGas: null, maxPriorityFeePerGas: null}))).toThrow();
    expect(() => validateRhTransfer(withTx(eth, {accessList: [{address: recipient, storageKeys: []}]}))).toThrow('Only one plain Robinhood Chain transfer');
  });
  it('refuses fee, nonce, lifetime, fingerprint and self-transfer violations', () => {
    const r = request('ETH');
    expect(() => validateRhTransfer(withTx(r, {gasLimit: '2000001'}))).toThrow('Fee or nonce policy');
    expect(() => validateRhTransfer(withTx(r, {gasLimit: '20999'}))).toThrow('Fee or nonce policy');
    expect(() => validateRhTransfer(withTx(r, {maxFeePerGas: '20000000000'}))).toThrow('Fee or nonce policy');
    expect(() => validateRhTransfer(withTx(r, {maxPriorityFeePerGas: '200000001'}))).toThrow();      // the transaction library itself refuses tip > cap
    expect(() => validateRhTransfer(withTx(r, {nonce: 4294967296}))).toThrow('Fee or nonce policy');
    expect(() => validateRhTransfer({...r, amount: '2'})).toThrow('fingerprint mismatch');
    expect(() => validateRhTransfer(refingerprint({...r, expiresAt: new Date(Date.parse(r.createdAt) + RH_TRANSFER_TTL + 1000).toISOString()}))).toThrow('lifetime');
    expect(() => validateRhTransfer(r, Date.parse(r.expiresAt))).toThrow('expired');
    expect(validateRhTransfer(r, Date.parse(r.expiresAt), false)).toEqual(r);
    expect(() => request('ETH', {recipient: vault.public.evmAddress})).toThrow('Self transfers');
    expect(() => request('ETH', {amount: 0n})).toThrow();
    expect(() => validateRhTransfer({...r, extra: 'x'})).toThrow();
  });
});

describe('Robinhood Chain transfer transport and key core', () => {
  it.each(['ETH', 'WETH', 'USDG'] as const)('round-trips the %s request frame', asset => {
    const r = request(asset); expect(decodeRhTransferRequestFrame(encodeRhTransferRequestFrame(r))).toEqual(r);
    expect(decodeRhTransferSigningFrame(encodeRhTransferSigningFrame(r, vault, r.fingerprint, password)).password).toBe(password);
  });
  it.each(['magic', 'truncated', 'trailing', 'oversize', 'asset'])('rejects %s frames', async kind => {
    const r = request('ETH'), valid = encodeRhTransferSigningFrame(r, vault, r.fingerprint, password);
    const invalid = kind === 'truncated' ? Buffer.from(valid.subarray(0, -1)) : kind === 'trailing' ? Buffer.concat([valid, Buffer.from([0])]) : kind === 'oversize' ? Buffer.alloc(MAX_RH_TRANSFER_SIGN_FRAME + 1) : Buffer.from(valid);
    if (kind === 'magic') invalid[0] ^= 1; if (kind === 'asset') invalid[19] = 9;
    await expect(signRhTransferFrame(invalid)).rejects.toThrow(); expect(invalid.every(b => b === 0)).toBe(true);
  });
  it.each(['ETH', 'WETH', 'USDG'] as const)('signs the exact %s transfer with the vault key and verifies it', async asset => {
    const r = request(asset), response = decodeRhTransferResponseFrame(await signRhTransferFrame(encodeRhTransferSigningFrame(r, vault, r.fingerprint, password)));
    const tx = Transaction.from(response.rawSignedTransaction);
    expect(tx.from).toBe(vault.public.evmAddress); expect(tx.unsignedSerialized).toBe(r.unsignedTransaction); expect(tx.chainId).toBe(4663n); expect(tx.hash).toBe(response.transactionHash);
    expect(verifyMessage(rhTransferApproval(r), response.approvalSignature)).toBe(vault.public.evmAddress);
    expect(verifyRhTransferResponse(response, r, vault.public)).toEqual(response);
    expect(() => verifyRhTransferResponse(response, r, other.public)).toThrow();
    expect(() => verifyRhTransferResponse({...response, transactionHash: '0x' + '00'.repeat(32)}, r, vault.public)).toThrow('Wrong signer or altered');
  }, 30000);
  it('refuses a wrong password, another vault, a changed fingerprint and an expired request', async () => {
    const r = request('WETH');
    await expect(signRhTransferFrame(encodeRhTransferSigningFrame(r, vault, r.fingerprint, password + 'x'))).rejects.toThrow();
    await expect(signRhTransferFrame(encodeRhTransferSigningFrame(r, other, r.fingerprint, password))).rejects.toThrow('different vault');
    await expect(signRhTransferFrame(encodeRhTransferSigningFrame(r, vault, '0x' + '44'.repeat(32), password))).rejects.toThrow('different vault');
    const old = request('WETH', {now: Date.now() - RH_TRANSFER_TTL - 1000});
    await expect(signRhTransferFrame(encodeRhTransferSigningFrame(old, vault, old.fingerprint, password))).rejects.toThrow('expired');
  }, 30000);
  it('a signature from another key never verifies', async () => {
    const r = request('ETH'), stranger = Wallet.createRandom(), raw = await stranger.signTransaction(Transaction.from(r.unsignedTransaction));
    expect(() => verifyRhTransferResponse({version: 1, requestId: r.requestId, deviceId: r.deviceId, fingerprint: r.fingerprint, signedAt: new Date().toISOString(), rawSignedTransaction: raw,
      approvalSignature: stranger.signMessageSync(rhTransferApproval(r)), transactionHash: Transaction.from(raw).hash}, r, vault.public)).toThrow('Wrong signer');
  });
});

describe('desktop gate fixture', () => {
  it('writes the three signer reviews for tests/robinhood-transfer-desktop.test.py', async () => {
    const {writeFileSync, mkdirSync} = await import('node:fs'), {join} = await import('node:path');
    const now = Date.now(), reviews = (['ETH', 'WETH', 'USDG'] as const).map(asset => rhTransferReview(request(asset, {now})));
    mkdirSync(join(__dirname, '..', 'work'), {recursive: true});
    writeFileSync(join(__dirname, '..', 'work', 'robinhood-review-fixture.json'), JSON.stringify({now: new Date(now).toISOString(), reviews}, null, 2) + '\n');
    expect(reviews).toHaveLength(3);
  });
});

describe('combined USB surface', () => {
  it('admits only inspect and sign for the robinhood-transfer scope', () => {
    const decode = (value: unknown) => decodeCombinedUsbCommand(Buffer.from(JSON.stringify(value)));
    expect(USB_SCOPES).toContain('robinhood-transfer');
    expect(COMBINED_USB_FILES).toContain('unsigned-robinhood-transfer.json'); expect(COMBINED_USB_FILES).toContain('signed-robinhood-transfer.json');
    expect(decode({scope: 'robinhood-transfer', action: 'inspect'})).toEqual({scope: 'robinhood-transfer', action: 'inspect'});
    expect(() => decode({scope: 'robinhood-transfer', action: 'sign', password: 'p', fingerprint: '0x' + 'aa'.repeat(32)})).toThrow();
    expect(() => decode({scope: 'robinhood-transfer', action: 'sign', password: 'p', fingerprint: '0x' + 'aa'.repeat(32), consent: true})).not.toThrow();
    for (const action of ['recover', 'set-aside', 'review', 'submit']) expect(() => decode({scope: 'robinhood-transfer', action, consent: true})).toThrow();
    expect(() => decode({scope: 'robinhood', action: 'inspect'})).toThrow();
  });
});
