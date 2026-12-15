// One-shot v3 key process: typed bounded frames, no media JSON or filesystem.
import {createMultiVault, unlockMultiVault} from './multi-vault-primitives';
import {decodeUsbVaultCommand, encodeUsbVaultResult} from './usb-vault-boundary-codec';
export async function runUsbVaultFrame(frame: Buffer) {
  try {
    const c = decodeUsbVaultCommand(frame);
    const vault = c.operation === 'create-v3' ? await createMultiVault(c.password) : c.vault!;
    // Generated and supplied vaults must decrypt to independently derived public
    // identities before encrypted/public output can leave this worker.
    const keys = await unlockMultiVault(vault, c.password); let retained: Uint8Array | undefined;
    try {
      const storage = Object.getOwnPropertyDescriptor(keys.sol, '_keypair')?.value;
      const bytes = storage && Object.getOwnPropertyDescriptor(storage, 'secretKey')?.value;
      if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 64) throw Error('Unsupported key storage.'); retained = bytes;
      if (keys.evm.address !== vault.public.evmAddress || keys.sol.publicKey.toBase58() !== vault.public.solanaAddress) throw Error('Decrypted public identity differs.');
    } finally {retained?.fill(0);}
    return encodeUsbVaultResult(c.operation, c.binding, vault);
  } finally {frame.fill(0);}
  // JS/Ethers string/runtime copies cannot be guaranteed erased. Exit is mandatory.
}
