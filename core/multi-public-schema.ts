// Public v3 wallet identity only. No transaction formats or signing authority.
import {z} from 'zod';
import {getAddress, ZeroAddress} from 'ethers';
import {PublicKey} from '@solana/web3.js';
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(v => {try {return getAddress(v) !== ZeroAddress;} catch {return false;}});
const publicKey = z.string().max(44).refine(v => {try {return new PublicKey(v).toBase58() === v;} catch {return false;}});
export const multiPublicSchema = z.object({version: z.literal(3), deviceId: z.string().uuid(), createdAt: z.string().datetime(), evmAddress: address, solanaAddress: publicKey}).strict();
export type MultiPublic = z.infer<typeof multiPublicSchema>;
