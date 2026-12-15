// OFFLINE PROCESS ONLY. Exact reviewed Windows HKDF scope and info bytes are
// preserved. The derived signer only creates a request-scoped MessageSent account.
import {hkdfSync, createHash} from 'node:crypto';
import {Keypair, PublicKey} from '@solana/web3.js';
import {z} from 'zod';
import {unlockMultiVault} from './multi-vault-primitives';
import {multiVaultSchema} from './multi-vault-format';
export const cctpDirectAuxiliaryScopeSchema = z.object({requestId: z.string().uuid(), deviceId: z.string().uuid(), from: z.string().max(44)}).strict();
export type CctpDirectAuxiliaryScope = z.infer<typeof cctpDirectAuxiliaryScopeSchema>;
export function cctpDirectRetainedSecret(keypair: object): Uint8Array {const storage = Object.getOwnPropertyDescriptor(keypair, '_keypair')?.value, bytes = storage && Object.getOwnPropertyDescriptor(storage, 'secretKey')?.value; if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 64) throw Error('Unsupported key storage.'); return bytes;}
export async function withCctpDirectAuxiliary<T>(inputVault: unknown, password: string, input: unknown, callback: (aux: Keypair, source: Keypair, scope: CctpDirectAuxiliaryScope) => Promise<T>): Promise<T> {
  const vault = multiVaultSchema.parse(inputVault), scope = cctpDirectAuxiliaryScopeSchema.parse(input);
  if (scope.deviceId !== vault.public.deviceId || scope.from !== vault.public.solanaAddress || !PublicKey.isOnCurve(new PublicKey(scope.from).toBytes())) throw Error('CCTP auxiliary scope belongs to another wallet.');
  const keys = await unlockMultiVault(vault, password); let seed: Buffer | undefined, auxiliary: Keypair | undefined;
  try {
    if (keys.sol.publicKey.toBase58() !== scope.from) throw Error('CCTP source key differs.');
    const salt = createHash('sha256').update('DriveKey CCTP auxiliary scope v1\n' + scope.deviceId + '\n' + scope.requestId + '\n' + scope.from).digest();
    seed = Buffer.from(hkdfSync('sha256', cctpDirectRetainedSecret(keys.sol).subarray(0, 32), salt, Buffer.from('DriveKey disposable CCTP message account signer v1'), 32));
    auxiliary = Keypair.fromSeed(seed); seed.fill(0); return await callback(auxiliary, keys.sol, scope);
  } finally {seed?.fill(0); if (auxiliary) cctpDirectRetainedSecret(auxiliary).fill(0); cctpDirectRetainedSecret(keys.sol).fill(0);}
}
/** Public preregistration handshake: request UUID precedes final transaction. */
export function deriveCctpDirectAuxiliaryPublic(vault: unknown, password: string, input: unknown) {
  return withCctpDirectAuxiliary(vault, password, input, async (aux, _source, scope) => ({version: 1 as const, kind: 'cctp-message-account-public-key' as const, requestId: scope.requestId, deviceId: scope.deviceId, source: scope.from, auxiliaryPublicKey: aux.publicKey.toBase58(), financialTransactionSigned: false as const}));
}
