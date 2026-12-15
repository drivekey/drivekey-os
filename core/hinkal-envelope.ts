import {getAddress, keccak256, recoverAddress, Signature, toUtf8Bytes} from 'ethers';
import {z} from 'zod';
import {parseStrictPublicJson} from './strict-public-json';

/** An SDK observation is not an independently accepted production trust root. */
export const HINKAL_ACCEPTED_ENCLAVE_SIGNER: string | null = null;
export const HINKAL_ENVELOPE_LIMIT = 65_536;

const envelopeSchema = z.object({
  data: z.string().min(2).max(HINKAL_ENVELOPE_LIMIT),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
}).strict();

/**
 * Verify the exact SDK signed response bytes, before interpreting any job fields.
 * This verifies provider attribution only. Notes, calldata, fees, contract policy,
 * expiry and user consent must be checked before any spending signature is made.
 */
export function inspectHinkalEnvelope(text: string, acceptedSigner = HINKAL_ACCEPTED_ENCLAVE_SIGNER) {
  if (!acceptedSigner) throw Error('Hinkal enclave signing identity has not been accepted.');
  const signer = getAddress(acceptedSigner);
  if (signer === '0x0000000000000000000000000000000000000000') throw Error('Invalid Hinkal signer.');
  const envelope = envelopeSchema.parse(parseStrictPublicJson(text, HINKAL_ENVELOPE_LIMIT));
  const digest = keccak256(toUtf8Bytes(envelope.data));
  const signature = Signature.from(envelope.signature);
  if (signature.serialized.toLowerCase() !== envelope.signature.toLowerCase()) {
    throw Error('Non-canonical Hinkal envelope signature.');
  }
  if (getAddress(recoverAddress(digest, signature)) !== signer) {
    throw Error('Hinkal envelope signer does not match the accepted identity.');
  }
  const payload = parseStrictPublicJson(envelope.data, HINKAL_ENVELOPE_LIMIT);
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw Error('Hinkal response must contain an object.');
  }
  return {
    payload: payload as Record<string, unknown>,
    payloadDigest: digest,
    signer,
    providerSignatureVerified: true as const,
    spendingAuthorized: false as const,
  };
}
