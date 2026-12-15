// OFFLINE KEY PROCESS ONLY. No provider or arbitrary message can be selected.
import {getAddress, getBytes} from 'ethers';
import {hinkalAccountBody, hinkalAccountDigest, hinkalEnrollmentFingerprint, hinkalEnrollmentMessage,
  validateHinkalEnrollmentRequest, verifyHinkalEnrollment} from '../core/hinkal-account';
import {HINKAL_FIELD} from '../core/hinkal-evm-commitments';
import {createHinkalSpendingSession, HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';

export async function enrollHinkalAccount(requestInput: unknown, vaultInput: unknown, password: string, approvedFingerprint: string) {
  const request = validateHinkalEnrollmentRequest(requestInput), vault = multiVaultSchema.parse(vaultInput);
  const check = () => {
    validateHinkalEnrollmentRequest(request);
    if (approvedFingerprint !== hinkalEnrollmentFingerprint(request) || request.deviceId !== vault.public.deviceId ||
        request.owner !== getAddress(vault.public.evmAddress)) throw Error('Hinkal enrollment approval or wallet changed.');
  };
  check();
  let solSecret: Uint8Array | undefined;
  let session: Awaited<ReturnType<typeof createHinkalSpendingSession>> | undefined;
  try {
    const keys = await unlockMultiVault(vault, password);
    const storage = Object.getOwnPropertyDescriptor(keys.sol, '_keypair')?.value;
    const secret = storage && Object.getOwnPropertyDescriptor(storage, 'secretKey')?.value;
    if (!(secret instanceof Uint8Array) || secret.byteLength !== 64) throw Error('Unsupported decrypted key storage.');
    solSecret = secret;
    check();
    if (getAddress(keys.evm.address) !== request.owner) throw Error('Unlocked Hinkal enrollment wallet differs.');
    session = await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)), request.owner);
    check();
    const body = hinkalAccountBody({kind: 'drivekey-hinkal-account', version: 1, chainId: 1, keyProfile: request.keyProfile,
      deviceId: request.deviceId, owner: request.owner, spendingPublicKey: session.spendingPublicKey,
      requestId: request.requestId, requestFingerprint: approvedFingerprint, enrolledAt: new Date().toISOString()});
    const account = {...body, ownerAttestation: await keys.evm.signMessage(hinkalEnrollmentMessage(body)),
      spendingAttestation: session.signVerifiedHash(BigInt(hinkalAccountDigest(body)) % HINKAL_FIELD)};
    check();
    return (await verifyHinkalEnrollment(account, request)).account;
  } finally { session?.dispose(); solSecret?.fill(0); }
}
