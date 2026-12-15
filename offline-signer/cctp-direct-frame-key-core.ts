// Called only by the fixed one-shot key worker after OS isolation.
import {decodeCctpDirectKeyFrame, encodeCctpDirectResponseFrame, encodeCctpDirectAuxiliaryResponseFrame} from './cctp-direct-boundary-codec';
import {signCctpDirectRequest} from './cctp-direct-key-core';
import {deriveCctpDirectAuxiliaryPublic} from './cctp-direct-auxiliary';
import {validateCctpDirectAuxiliaryRequest, verifyCctpDirectAuxiliaryResponse} from '../core/cctp-direct-auxiliary-protocol';
export async function runCctpDirectKeyFrame(frame: Buffer) {
  const c = decodeCctpDirectKeyFrame(frame);
  if (c.operation === 'sign') return encodeCctpDirectResponseFrame(await signCctpDirectRequest(c.vault, c.password, c.request, {fingerprint: c.fingerprint, consent: true}));
  const r = validateCctpDirectAuxiliaryRequest(c.request);
  if (r.deviceId !== c.vault.public.deviceId || r.from !== c.vault.public.solanaAddress || r.fingerprint !== c.fingerprint) throw Error('CCTP public derivation wallet or approval differs before unlock.');
  const publicValue = await deriveCctpDirectAuxiliaryPublic(c.vault, c.password, {deviceId: r.deviceId, requestId: r.requestId, from: r.from});
  validateCctpDirectAuxiliaryRequest(r);
  return encodeCctpDirectAuxiliaryResponseFrame(verifyCctpDirectAuxiliaryResponse({...publicValue, routeId: r.routeId, fingerprint: r.fingerprint, derivedAt: new Date().toISOString()}, r, c.vault.public));
}
