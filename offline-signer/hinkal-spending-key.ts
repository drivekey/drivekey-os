// OFFLINE KEY PROCESS ONLY. The login signature is spending-key material.
import {getHinkalCrypto} from '../core/hinkal-crypto-runtime';
import {getAddress, getBytes, hexlify, Signature, toBeHex, verifyMessage} from 'ethers';
import {HINKAL_FIELD} from '../core/hinkal-evm-commitments';
import {hashHinkalFields} from '../core/hinkal-note-crypto';

export const HINKAL_KEY_PROFILE = 'hinkal-sdk-v1' as const;
export const HINKAL_LOGIN_MESSAGE = 'Sign to deterministically derive your Hinkal shielded account keys.';

/** Consumes the provided buffer. Never serialize the session or its nullifying key. */
export async function createHinkalSpendingSession(loginSignature: Uint8Array, expectedEvmAddress: string) {
  let seed: Uint8Array | undefined;
  try {
    if (loginSignature.byteLength !== 65) throw Error('Invalid Hinkal login signature length.');
    const encoded = hexlify(loginSignature), normalized = Signature.from(encoded).serialized;
    if (encoded.toLowerCase() !== normalized.toLowerCase() ||
        getAddress(verifyMessage(HINKAL_LOGIN_MESSAGE, normalized)) !== getAddress(expectedEvmAddress)) {
      throw Error('Hinkal login signature belongs to a different wallet or profile.');
    }
    // The SDK field encoder reduces its 65-byte signature modulo the field.
    const signatureField = BigInt(encoded) % HINKAL_FIELD;
    let nullifyingKey = (await hashHinkalFields([signatureField])) % (2n ** 250n);
    if (nullifyingKey === 0n) throw Error('Invalid zero Hinkal nullifying key.');
    seed = getBytes(toBeHex(await hashHinkalFields([1n, signatureField])));
    const crypto = await getHinkalCrypto();
    const point = crypto.publicKey(seed);
    if (!crypto.jub.inSubgroup(point)) throw Error('Invalid Hinkal spending public key.');
    const publicKey = point.map(p => p.toString()) as [string, string];
    let disposed = false;
    const retainedSeed = seed;
    seed = undefined;
    return {
      profile: HINKAL_KEY_PROFILE,
      spendingPublicKey: publicKey,
      getNullifyingKey() {
        if (disposed) throw Error('Hinkal key session has ended.');
        return nullifyingKey;
      },
      signVerifiedHash(message: bigint) {
        if (disposed) throw Error('Hinkal key session has ended.');
        if (message < 0n || message >= HINKAL_FIELD) throw Error('Invalid Hinkal spending hash.');
        const signature = crypto.sign(retainedSeed, message);
        if (!crypto.verify(message, signature, point)) throw Error('Hinkal signature self-check failed.');
        return {R8: signature.R8.map(p => p.toString()) as [string, string], S: signature.S.toString()};
      },
      dispose() { retainedSeed.fill(0); nullifyingKey = 0n; disposed = true; },
    };
  } finally {
    seed?.fill(0);
    loginSignature.fill(0);
  }
  // JS strings, bigint copies and library temporaries are not reliably erasable.
  // The one-shot key process must exit before any response is published to media.
}
