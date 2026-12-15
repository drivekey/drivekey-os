// DriveKey R101 trial kit, shared logic: the online side of a Robinhood Chain transfer (ETH, WETH, USDG).
// It never holds a key. It prepares the unsigned request for the stick and submits the stick's signed answer.
// Every network call goes to a local RPC (a local fork of chain 4663). It cannot send to a real network.
import {Interface, Transaction, getAddress, keccak256, parseUnits, formatUnits, AbiCoder, toBeHex, zeroPadValue} from 'ethers';
import {multiPublicSchema} from '../source/core/multi-public-schema';
import {checkKnownRobinhoodProxy, ROBINHOOD_WETH_IDENTITY, ROBINHOOD_USDG_IDENTITY} from '../source/core/robinhood-proxy-identity';
import {buildRhTransfer, validateRhTransfer, verifyRhTransferResponse, rhTransferFingerprint, rhTransferReview, RH_TRANSFER_MAX_FEE, RH_TRANSFER_TTL, type RhTransferRequest} from '../source/core/robinhood-transfer-protocol';

export const TOKENS = {WETH: ROBINHOOD_WETH_IDENTITY, USDG: ROBINHOOD_USDG_IDENTITY} as const;
const ERC20 = new Interface(['function balanceOf(address) view returns (uint256)', 'function transfer(address to,uint256 amount) returns (bool)', 'function approve(address spender,uint256 amount) returns (bool)']);
export type Asset = 'ETH' | 'WETH' | 'USDG';
export const ASSETS: readonly Asset[] = ['ETH', 'WETH', 'USDG'];
export const TAMPER_KINDS = ['chain', 'implementation', 'fee', 'wallet', 'plain', 'expired'] as const;
export type TamperKind = typeof TAMPER_KINDS[number];

export function isLocal(url: string) {const host = new URL(url).hostname; return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';}
export function rpcFor(url: string) {
  if (!isLocal(url)) throw Error('This trial kit talks only to a local fork (127.0.0.1). The real chain is not enabled.');
  let id = 0;
  return async (method: string, params: unknown[] = []) => {
    const reply = await fetch(url, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: ++id, method, params})});
    const body = await reply.json() as {result?: unknown; error?: {message?: string}};
    if (body.error) throw Error(method + ': ' + (body.error.message ?? 'RPC error'));
    return body.result;
  };
}
export type Rpc = ReturnType<typeof rpcFor>;
export async function assertChain(rpc: Rpc) {
  const id = await rpc('eth_chainId');
  if (id !== '0x1237') throw Error('Wrong network: the RPC reports chain ' + Number(id) + ', not Robinhood Chain 4663.');
}
export async function balance(rpc: Rpc, asset: Asset, owner: string): Promise<bigint> {
  if (asset === 'ETH') return BigInt(await rpc('eth_getBalance', [owner, 'latest']) as string);
  return BigInt(await rpc('eth_call', [{to: TOKENS[asset].token, data: ERC20.encodeFunctionData('balanceOf', [owner])}, 'latest']) as string);
}
export const decimalsOf = (asset: Asset) => asset === 'ETH' ? 18 : TOKENS[asset].decimals;
export async function balances(rpc: Rpc, owner: string) {
  const out: Record<string, string> = {};
  for (const asset of ASSETS) out[asset] = formatUnits(await balance(rpc, asset, owner), decimalsOf(asset));
  return out;
}

export async function prepareRequest(input: {rpcUrl: string; wallet: unknown; asset: string; to: string; amount: string}) {
  const rpc = rpcFor(input.rpcUrl), wallet = multiPublicSchema.parse(input.wallet), asset = input.asset as Asset;
  if (!ASSETS.includes(asset)) throw Error('Asset must be ETH, WETH or USDG.');
  await assertChain(rpc);
  let recipient: string; try {recipient = getAddress(input.to.trim());} catch {throw Error('The recipient is not a valid address.');}
  let amount: bigint; try {amount = parseUnits(input.amount.trim(), decimalsOf(asset));} catch {throw Error('The amount is not a valid number for ' + asset + '.');}
  if (amount <= 0n) throw Error('The amount must be above zero.');
  const from = getAddress(wallet.evmAddress);
  if (from === recipient) throw Error('The recipient is this wallet. Use another address.');
  let identity: {proxyCodeHash: string; implementation: string; implementationCodeHash: string} | undefined;
  if (asset !== 'ETH') {
    // Fresh read of the proxy code, implementation slot and implementation code; any change from the pins stops here.
    const seen = await checkKnownRobinhoodProxy(rpc, TOKENS[asset].token);
    identity = {proxyCodeHash: TOKENS[asset].proxyCodeHash, implementation: seen!.implementation, implementationCodeHash: seen!.implementationCodeHash};
  }
  const call = asset === 'ETH' ? {from, to: recipient, value: toBeHex(amount)} : {from, to: TOKENS[asset].token, data: ERC20.encodeFunctionData('transfer', [recipient, amount])};
  if (await balance(rpc, asset, from) < amount) throw Error('The wallet holds less ' + asset + ' than the amount.');
  await rpc('eth_call', [call, 'latest']);                                     // the transfer must not revert now
  const estimate = BigInt(await rpc('eth_estimateGas', [call]) as string), gasLimit = estimate * 3n / 2n < 21_000n ? 21_000n : estimate * 3n / 2n;
  const block = await rpc('eth_getBlockByNumber', ['latest', false]) as {baseFeePerGas?: string};
  const maxFeePerGas = BigInt(block.baseFeePerGas ?? '0x0') * 2n + 1n;
  if (gasLimit * maxFeePerGas > RH_TRANSFER_MAX_FEE) throw Error('Network fee is above the 0.001 ETH ceiling; nothing prepared.');
  const nonce = Number(BigInt(await rpc('eth_getTransactionCount', [from, 'pending']) as string));
  const request = buildRhTransfer({asset, deviceId: wallet.deviceId, from, recipient, amount, nonce, gasLimit, maxFeePerGas, maxPriorityFeePerGas: 0n, identity});
  return {request, review: rhTransferReview(request)};
}

export async function submitSigned(input: {rpcUrl: string; request: unknown; wallet: unknown; response: unknown}) {
  const rpc = rpcFor(input.rpcUrl), request = validateRhTransfer(input.request);
  const response = verifyRhTransferResponse(input.response, request, input.wallet);
  await assertChain(rpc);
  if (request.asset !== 'ETH') await checkKnownRobinhoodProxy(rpc, request.token);       // again, immediately before sending
  const from = getAddress(request.from), recipient = getAddress(request.recipient);
  const before = {sender: await balance(rpc, request.asset, from), recipient: await balance(rpc, request.asset, recipient)};
  const hash = await rpc('eth_sendRawTransaction', [response.rawSignedTransaction]);
  if (hash !== response.transactionHash) throw Error('The RPC returned a different transaction hash.');
  let receipt: {status?: string; blockNumber?: string; gasUsed?: string} | null = null;
  for (let i = 0; i < 60 && !receipt; i++) {receipt = await rpc('eth_getTransactionReceipt', [hash]) as typeof receipt; if (!receipt) await new Promise(r => setTimeout(r, 500));}
  if (!receipt) throw Error('No receipt after 30 s.');
  const after = {sender: await balance(rpc, request.asset, from), recipient: await balance(rpc, request.asset, recipient)};
  const decimals = decimalsOf(request.asset), moved = after.recipient - before.recipient;
  return {settled: receipt.status === '0x1' && moved === BigInt(request.amount), where: 'local fork of chain 4663 at ' + input.rpcUrl, asset: request.asset,
    transactionHash: hash as string, status: receipt.status, blockNumber: Number(receipt.blockNumber), gasUsed: Number(receipt.gasUsed), from, recipient,
    amount: formatUnits(request.amount, decimals) + ' ' + request.asset, recipientReceived: formatUnits(moved, decimals) + ' ' + request.asset,
    senderChange: formatUnits(after.sender - before.sender, decimals) + ' ' + request.asset, fingerprint: request.fingerprint, realNetwork: false};
}

/** Local fork only: gives the test wallet ETH and token balances by writing fork state. Nothing like this exists on a real chain. */
export async function fundWallet(input: {rpcUrl: string; wallet: unknown}) {
  const rpc = rpcFor(input.rpcUrl), owner = getAddress(multiPublicSchema.parse(input.wallet).evmAddress);
  await assertChain(rpc);
  await rpc('anvil_setBalance', [owner, toBeHex(10n ** 17n)]);
  const coder = AbiCoder.defaultAbiCoder(), report: Record<string, string> = {ETH: formatUnits(await balance(rpc, 'ETH', owner), 18)};
  for (const asset of ['WETH', 'USDG'] as const) {
    const token = TOKENS[asset].token, want = asset === 'WETH' ? 10n ** 16n : 25_000_000n, word = zeroPadValue(toBeHex(want), 32);
    // The storage words a balanceOf(owner) call reads are the candidates; the usual mapping slots are the fallback.
    const listed = await rpc('eth_createAccessList', [{from: owner, to: token, data: ERC20.encodeFunctionData('balanceOf', [owner])}, 'latest']).catch(() => null) as
      {accessList?: {address: string; storageKeys: string[]}[]} | null;
    const read = (listed?.accessList ?? []).filter(entry => getAddress(entry.address) === getAddress(token)).flatMap(entry => entry.storageKeys);
    const bases = [...Array.from({length: 64}, (_, i) => BigInt(i)), BigInt('0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00')];
    const slots = [...read.filter(key => !key.startsWith('0x360894a1')), ...bases.map(base => keccak256(coder.encode(['address', 'uint256'], [owner, base])))];
    let done = false;
    for (const slot of slots) {
      const snapshot = await rpc('evm_snapshot');
      await rpc('anvil_setStorageAt', [token, slot, word]);
      if (await balance(rpc, asset, owner) === want) {done = true; break;}
      await rpc('evm_revert', [snapshot]);
    }
    if (!done) throw Error('Balance slot of ' + asset + ' not found on the fork.');
    report[asset] = formatUnits(want, TOKENS[asset].decimals);
  }
  return {funded: owner, where: 'local fork only', balances: report};
}

/** Test only: a request the stick must refuse, with a correct fingerprint so the refusal is for the named reason alone. */
export function tamperRequest(input: unknown, kind: string): {request: Record<string, unknown>; onlineValidatorRefusal: string} {
  const request = JSON.parse(JSON.stringify(input)) as Record<string, any>; delete request.fingerprint;
  const tx = Transaction.from(request.unsignedTransaction);
  if (kind === 'chain') {tx.chainId = 1n; request.chainId = 1;}
  else if (kind === 'implementation') {
    if (request.asset === 'ETH') throw Error('A token request is required.');
    request.implementation = '0x' + '11'.repeat(20);
  } else if (kind === 'fee') tx.maxFeePerGas = RH_TRANSFER_MAX_FEE / tx.gasLimit + 1n;
  else if (kind === 'wallet') request.deviceId = '00000000-0000-4000-8000-000000000001';
  else if (kind === 'plain') tx.data = request.asset === 'ETH' ? '0x00' : ERC20.encodeFunctionData('approve', [request.recipient, BigInt(request.amount)]);
  else if (kind === 'expired') {
    const created = Date.now() - RH_TRANSFER_TTL - 60_000;
    request.createdAt = new Date(created).toISOString(); request.expiresAt = new Date(created + RH_TRANSFER_TTL).toISOString();
  } else throw Error('Kind must be one of: ' + TAMPER_KINDS.join(', ') + '.');
  request.unsignedTransaction = tx.unsignedSerialized;
  request.fingerprint = rhTransferFingerprint(request as RhTransferRequest);
  let refusedOnline = ''; try {validateRhTransfer(request);} catch (error) {refusedOnline = String((error as Error).message).slice(0, 300);}
  return {request, onlineValidatorRefusal: refusedOnline};
}
