// Pure JavaScript only: compatible with the existing --jitless/--no-addons sandbox.
import {buildBabyJubRN, buildEddsaRN, buildPoseidonRN} from 'circomlibjs-hinkal-fork';
import {HINKAL_FIELD as P} from './hinkal-evm-commitments';
export type HinkalPoint = [bigint, bigint];
const SUBORDER = 21888242871839275222246405745257275088614511777268538073601725287587578984328n / 8n;
const mod = (n: bigint) => (n % P + P) % P;
let runtime: Promise<Awaited<ReturnType<typeof initialize>>> | undefined;
async function initialize() {
  const raw = buildBabyJubRN(), poseidon = buildPoseidonRN(), eddsa = await buildEddsaRN();
  function inSubgroup(point: HinkalPoint) {
    if (point.some(v => typeof v !== 'bigint' || v < 0n || v >= P)) return false;
    const [x, y] = point, x2 = x * x % P, y2 = y * y % P;
    if (mod(168700n * x2 + y2) !== mod(1n + 168696n * x2 * y2)) return false;
    const check = raw.mulPointEscalar(point, SUBORDER);
    return check[0] === 0n && check[1] === 1n;
  }
  const jub = {...raw, F: raw.F, Base8: raw.Base8, subOrder: SUBORDER,
    mulPointEscalar: (p: HinkalPoint, s: bigint) => raw.mulPointEscalar(p, s), inSubgroup};
  const hash = (...values: bigint[]) => poseidon(values);
  function verify(message: bigint, signature: {R8: HinkalPoint; S: bigint}, publicKey: HinkalPoint) {
    if (message < 0n || message >= P || signature.S < 0n || signature.S >= SUBORDER ||
        !inSubgroup(signature.R8) || !inSubgroup(publicKey) ||
        (publicKey[0] === 0n && publicKey[1] === 1n)) return false;
    const h = hash(signature.R8[0], signature.R8[1], publicKey[0], publicKey[1], message);
    const left = raw.mulPointEscalar(raw.Base8, signature.S);
    const right = raw.addPoint(signature.R8, raw.mulPointEscalar(publicKey, h * 8n));
    return left[0] === right[0] && left[1] === right[1];
  }
  return {jub, hash, publicKey: (seed: Uint8Array) => eddsa.prv2pub(seed),
    sign: (seed: Uint8Array, message: bigint) => eddsa.signPoseidon(seed, message), verify};
}
export function getHinkalCrypto() { return runtime ??= initialize(); }
export type HinkalJub = Awaited<ReturnType<typeof getHinkalCrypto>>['jub'];
