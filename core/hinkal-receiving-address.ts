import {getBytes, hexlify, keccak256, toBeHex} from 'ethers';
import nacl from 'tweetnacl';
import {getHinkalCrypto} from './hinkal-crypto-runtime';
import {HINKAL_FIELD} from './hinkal-evm-commitments';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';

/** SDK-compatible receiving details, from viewing material only. Never accepts
 * a spending seed, performs a network call, or grants deposit/spend approval. */
export async function createHinkalReceivingAddress(nullifyingKey: bigint, spendingPublicKey: [string, string]) {
  if (typeof nullifyingKey !== 'bigint' || nullifyingKey <= 0n || nullifyingKey >= 2n ** 250n) throw Error('Invalid Hinkal viewing key.');
  const {jub, hash} = await getHinkalCrypto();
  let scalar = BigInt(hexlify(crypto.getRandomValues(new Uint8Array(31))));
  // Same bounded-scalar requirement as SDK UserKeys.findCorrectRandomization.
  let ready = false;
  for (let attempt = 0; attempt < 4096; attempt++) {
    if (scalar > 0n && scalar < 2n ** 250n && scalar * nullifyingKey % HINKAL_FIELD < 2n ** 250n) {ready = true; break;}
    scalar = scalar * 10n % HINKAL_FIELD;
  }
  if (!ready) throw Error('Could not generate Hinkal receiving randomness. Try again.');
  const H0 = jub.mulPointEscalar(jub.Base8, scalar).map(value => BigInt(jub.F.toString(value)));
  const H1 = jub.mulPointEscalar(H0 as [bigint, bigint], nullifyingKey).map(value => BigInt(jub.F.toString(value)));
  const pub = spendingPublicKey.map(BigInt) as [bigint, bigint];
  if (!jub.inSubgroup(pub) || (pub[0] === 0n && pub[1] === 1n)) throw Error('Invalid Hinkal spending public key.');
  const sign = (n: bigint) => n > HINKAL_FIELD / 2n ? 1n : 0n;
  const stealth = hash(2n * sign(H0[0]) + sign(H1[0]), H0[1], H1[1], pub[0], pub[1], nullifyingKey);
  const seed = getBytes(keccak256(toBeHex(nullifyingKey)));
  // The same crypto_box_seed_keypair construction already used by the pure
  // deposit/output verifiers. It also works in the JIT-less offline key process.
  const digest=nacl.hash(seed);seed.fill(0);const secret=digest.slice(0,32);digest.fill(0);
  const pair = (() => {try {return nacl.box.keyPair.fromSecretKey(secret);} finally {secret.fill(0);}})();
  try {
    return await parseHinkalPrivateRecipient([toBeHex(stealth), ...H0.map(String), ...H1.map(String), hexlify(pair.publicKey)].join(','));
  } finally {pair.secretKey.fill(0);}
}
