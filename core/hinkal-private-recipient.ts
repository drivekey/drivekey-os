import {getHinkalCrypto} from './hinkal-crypto-runtime';
import {HINKAL_FIELD} from './hinkal-evm-commitments';
import nacl from 'tweetnacl';

/** SDK recipientInfo: stealth,H0x,H0y,H1x,H1y,X25519 public key.
 * Structural validation cannot prove that the recipient controls these keys.
 */
export async function parseHinkalPrivateRecipient(text: string) {
  if (typeof text !== 'string' || text.length > 512) throw Error('Invalid Hinkal private recipient.');
  const parts = text.split(',');
  if (parts.length !== 6 || !/^0x(?:[0-9a-fA-F]{2}){1,32}$/.test(parts[0]) ||
      !/^0x[0-9a-fA-F]{64}$/.test(parts[5]) || BigInt(parts[5]) === 0n ||
      parts.slice(1, 5).some(x => !/^(0|[1-9][0-9]{0,77})$/.test(x))) {
    throw Error('Invalid Hinkal private recipient.');
  }
  const stealth = BigInt(parts[0]), values = parts.slice(1, 5).map(BigInt);
  if (stealth <= 0n || stealth >= HINKAL_FIELD || values.some(x => x >= HINKAL_FIELD)) {
    throw Error('Hinkal private recipient field out of range.');
  }
  const {jub} = await getHinkalCrypto();
  // Reject noncontributory X25519 public keys. This fixed probe scalar is public
  // validation data, not wallet material or an encryption secret.
  const encryptionKey = Uint8Array.from(parts[5].slice(2).match(/../g)!, x => parseInt(x, 16));
  if (nacl.scalarMult(new Uint8Array(32).fill(7), encryptionKey).every(x => x === 0)) {
    throw Error('Invalid Hinkal recipient encryption key.');
  }
  const H0: [bigint, bigint] = [values[0], values[1]], H1: [bigint, bigint] = [values[2], values[3]];
  for (const point of [H0, H1]) {
    if ((point[0] === 0n && point[1] === 1n) || !jub.inSubgroup(point)) throw Error('Invalid Hinkal recipient point.');
  }
  return {recipientInfo: text, stealthAddress: stealth.toString(), H0: H0.map(String) as [string, string],
    H1: H1.map(String) as [string, string], encryptionPublicKey: parts[5]};
}
