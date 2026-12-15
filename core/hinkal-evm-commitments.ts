import {AbiCoder, getAddress, keccak256} from 'ethers';
import {z} from 'zod';

export const HINKAL_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const abi = AbiCoder.defaultAbiCoder();
const decimal = z.string().regex(/^(0|[1-9][0-9]{0,77})$/);
const field = decimal.refine(v => BigInt(v) < HINKAL_FIELD, 'Hinkal field value out of range');
const uint256 = decimal.refine(v => BigInt(v) < 2n ** 256n, 'uint256 out of range');
const int256 = z.string().regex(/^(0|[1-9][0-9]{0,77}|-[1-9][0-9]{0,76})$/)
  .refine(v => BigInt(v) >= -(2n ** 255n) && BigInt(v) < 2n ** 255n, 'int256 out of range');
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(v => {
  try { getAddress(v); return true; } catch { return false; }
}, 'Invalid EVM address');
const bytes = z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/).max(32770);
const row = z.array(field).max(16);
const matrix = z.array(row).max(16);
const ZERO = '0x0000000000000000000000000000000000000000';

const spendingSchema = z.object({
  chainId: z.number().int().positive().safe(),
  verifyingContract: address,
  rootHashHinkal: field,
  erc20TokenAddresses: z.array(address).min(1).max(16),
  amountChanges: z.array(field).min(1).max(16),
  outTimeStamp: field,
  inNullifiers: matrix,
  outCommitments: matrix,
  calldataHash: field,
  message: field,
  outH1Ax: field,
  outH1Ay: field,
  H0Ax: field,
  H0Ay: field,
}).strict();
export type HinkalEvmSpendingPreimage = z.infer<typeof spendingSchema>;

function checkRows(rows: string[][], tokens: number) {
  if (rows.length !== tokens || rows.some(r => r.length !== rows[0].length)) {
    throw Error('Hinkal note matrix dimensions do not match tokens.');
  }
}

/** SDK 0.3.17 EVM commitment. This does not validate notes, route policy or consent. */
export function computeHinkalEvmSpendingHash(input: unknown): bigint {
  const p = spendingSchema.parse(input);
  const count = p.erc20TokenAddresses.length;
  if (p.amountChanges.length !== count) throw Error('Hinkal amount/token count mismatch.');
  checkRows(p.inNullifiers, count); checkRows(p.outCommitments, count);
  const first = keccak256(abi.encode([
    'uint256', 'address', 'uint256', 'uint256[]', 'uint256[]',
    'uint256', 'uint256[]', 'uint256[]', 'uint256', 'uint256',
  ], [p.chainId, p.verifyingContract, p.rootHashHinkal,
    p.erc20TokenAddresses.map(a => BigInt(a)), p.amountChanges, p.outTimeStamp,
    p.inNullifiers.flat(), p.outCommitments.flat(), p.calldataHash, p.message]));
  const second = keccak256(abi.encode(['uint256', 'uint256', 'uint256', 'uint256'],
    [p.outH1Ax, p.outH1Ay, p.H0Ax, p.H0Ay]));
  return BigInt(keccak256(abi.encode(['uint256', 'uint256'], [first, second]))) % HINKAL_FIELD;
}

const calldataSchema = z.object({
  publicSignalCount: z.number().int().min(1).max(65535),
  relay: address,
  message: field,
  externalAddress: address,
  externalActionId: field,
  externalActionMetadata: bytes,
  slippageValues: z.array(int256).max(16),
  encryptedOutputs: z.array(z.array(bytes).max(16)).max(16),
  onChainEncryptedOutput: bytes,
  onChainCreation: z.array(z.boolean()).max(16),
  fee: z.object({token: address, flat: uint256, variableRate: uint256}).strict(),
  originalSender: address,
  // Hinkal's EVM prepared transaction path uses the default empty hooks/auth data.
  // General hook execution requires a separate decoded policy before admission.
}).strict();
export type HinkalEvmCalldataPreimage = z.infer<typeof calldataSchema>;

/** EVM prepare-tx commitment with the SDK's default hooks and empty auth data. */
export function computeHinkalEvmCalldataHash(input: unknown): bigint {
  const p = calldataSchema.parse(input);
  if (p.encryptedOutputs.length !== p.onChainCreation.length ||
      p.onChainCreation.length !== p.slippageValues.length) {
    throw Error('Hinkal calldata token dimensions do not match.');
  }
  const first = keccak256(abi.encode([
    'uint16', 'address', 'uint256',
    'tuple(address externalAddress,uint256 externalActionId,bytes externalActionMetadata)', 'int256[]',
  ], [p.publicSignalCount, p.relay, p.message,
    [p.externalAddress, p.externalActionId, p.externalActionMetadata], p.slippageValues]));
  const second = keccak256(abi.encode([
    'tuple(address,address,bytes,bytes)', 'bytes[][]', 'bytes',
    'tuple(address,uint256,uint256)', 'bool[]', 'address', 'bytes',
  ], [[ZERO, ZERO, '0x00', '0x00'], p.encryptedOutputs, p.onChainEncryptedOutput,
    [p.fee.token, p.fee.flat, p.fee.variableRate], p.onChainCreation, p.originalSender, '0x']));
  return BigInt(keccak256(abi.encode(['uint256', 'uint256'], [first, second]))) % HINKAL_FIELD;
}
