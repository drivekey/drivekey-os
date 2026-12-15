import {getHinkalCrypto, type HinkalJub} from './hinkal-crypto-runtime';
import {getAddress} from 'ethers';
import {z} from 'zod';
import {HINKAL_FIELD} from './hinkal-evm-commitments';

const field = z.string().regex(/^(0|[1-9][0-9]{0,77})$/)
  .refine(v => BigInt(v) < HINKAL_FIELD, 'Hinkal field value out of range');
const point = z.tuple([field, field]);
const token = z.string().regex(/^0x[0-9a-fA-F]{40}$/).refine(v => {
  try { getAddress(v); return true; } catch { return false; }
});
const noteSchema = z.object({amount: field, token, timestamp: field, H0: point}).strict();
export type HinkalOwnedNote = z.infer<typeof noteSchema>;

const getRuntime = getHinkalCrypto;
export async function hashHinkalFields(values: bigint[]) {
  if (values.length < 1 || values.length > 16 || values.some(v => v < 0n || v >= HINKAL_FIELD)) {
    throw Error('Invalid Hinkal hash input.');
  }
  return (await getRuntime()).hash(...values);
}
function checkedPoint(jub: HinkalJub, input: unknown): [bigint, bigint] {
  const [x, y] = point.parse(input).map(BigInt);
  const result: [bigint, bigint] = [jub.F.e(x), jub.F.e(y)];
  if ((x === 0n && y === 1n) || !jub.inSubgroup(result)) {
    throw Error('Hinkal point is not a non-identity prime-subgroup point.');
  }
  return result;
}
const sign = (x: bigint) => x > HINKAL_FIELD / 2n ? 1n : 0n;

export async function deriveHinkalStealthH1(H0: unknown, nullifyingKey: bigint) {
  if (typeof nullifyingKey !== 'bigint' || nullifyingKey <= 0n || nullifyingKey >= 2n ** 250n) {
    throw Error('Invalid Hinkal nullifying key.');
  }
  const {jub} = await getRuntime();
  return jub.mulPointEscalar(checkedPoint(jub, H0), nullifyingKey)
    .map(v => jub.F.toString(v)) as [string, string];
}

/** Reconstruct a non-padding note using locally held view/nullifier key material. */
export async function deriveHinkalOwnedNote(input: unknown, nullifyingKey: bigint, spendingPublicKey: unknown) {
  if (typeof nullifyingKey !== 'bigint' || nullifyingKey <= 0n || nullifyingKey >= 2n ** 250n) {
    throw Error('Invalid Hinkal nullifying key.');
  }
  const note = noteSchema.parse(input);
  if (note.amount === '0') throw Error('Padding notes must not be used as spendable notes.');
  const {jub, hash} = await getRuntime();
  const H0 = checkedPoint(jub, note.H0);
  const pub = checkedPoint(jub, spendingPublicKey);
  const H1 = jub.mulPointEscalar(H0, nullifyingKey);
  const [h0x, h0y] = H0.map(v => BigInt(jub.F.toString(v)));
  const [h1x, h1y] = H1.map(v => BigInt(jub.F.toString(v)));
  const [px, py] = pub.map(v => BigInt(jub.F.toString(v)));
  const stealthAddress = hash(2n * sign(h0x) + sign(h1x), h0y, h1y, px, py, nullifyingKey);
  const commitment = hash(BigInt(note.amount), BigInt(note.token), stealthAddress, BigInt(note.timestamp));
  const nullifier = hash(commitment, hash(nullifyingKey, commitment));
  return {stealthAddress: stealthAddress.toString(), commitment: commitment.toString(), nullifier: nullifier.toString()};
}

/** Reconstruct a public recipient note commitment without receiving its private key. */
export async function deriveHinkalRecipientCommitment(input: unknown) {
  const note = z.object({amount: field, token, timestamp: field, stealthAddress: field}).strict().parse(input);
  if (note.amount === '0') throw Error('Padding notes must not be used as recipient notes.');
  const {hash} = await getRuntime();
  return hash(BigInt(note.amount), BigInt(note.token), BigInt(note.stealthAddress), BigInt(note.timestamp)).toString();
}
