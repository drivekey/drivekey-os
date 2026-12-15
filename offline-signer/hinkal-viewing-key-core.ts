import {getAddress, getBytes} from 'ethers';
import {hinkalAccountId, verifyHinkalAccount} from '../core/hinkal-account';
import {encryptHinkalViewingSecret, hinkalViewingExportFingerprint, hinkalViewingExportRequestSchema,
  hinkalViewingAttestationMessage, verifyHinkalViewingAccess} from '../core/hinkal-viewing-access';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession, HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';

export async function exportHinkalViewingAccess(requestInput: unknown, accountInput: unknown, vaultInput: unknown,
  walletPassword: string, viewingPassword: string, approvedFingerprint: string) {
  const request = hinkalViewingExportRequestSchema.parse(requestInput), {account} = await verifyHinkalAccount(accountInput);
  const vault = multiVaultSchema.parse(vaultInput);
  if (walletPassword === viewingPassword) throw Error('The viewing passphrase must differ from the offline wallet passphrase.');
  const check = () => {
    const now = Date.now();
    if (now < request.createdAtMs || now >= request.expiresAtMs || request.expiresAtMs - request.createdAtMs > 600000 ||
        approvedFingerprint !== hinkalViewingExportFingerprint(request) || request.accountId !== hinkalAccountId(account) ||
        account.owner !== request.owner || account.deviceId !== request.deviceId ||
        request.owner !== getAddress(vault.public.evmAddress) || request.deviceId !== vault.public.deviceId) {
      throw Error('Hinkal viewing export approval, account, wallet or expiry changed.');
    }
  };
  check();
  let secret: Uint8Array | undefined;
  let session: Awaited<ReturnType<typeof createHinkalSpendingSession>> | undefined;
  try {
    const keys = await unlockMultiVault(vault, walletPassword);
    secret = Object.getOwnPropertyDescriptor(keys.sol, '_keypair')?.value?.secretKey;
    if (!(secret instanceof Uint8Array) || secret.byteLength !== 64) throw Error('Unsupported decrypted key storage.');
    session = await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)), request.owner);
    if (session.spendingPublicKey.some((x, i) => x !== account.spendingPublicKey[i])) throw Error('Hinkal account does not match the unlocked vault.');
    check();
    const body = await encryptHinkalViewingSecret({account, requestFingerprint: approvedFingerprint,
      nullifyingKey: session.getNullifyingKey(), viewingPassword});
    const access = {...body, ownerAttestation: await keys.evm.signMessage(hinkalViewingAttestationMessage(body))};
    check();
    return await verifyHinkalViewingAccess(access, account);
  } finally { session?.dispose(); secret?.fill(0); }
}
