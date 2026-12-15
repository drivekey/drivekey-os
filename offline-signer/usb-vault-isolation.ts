import {runSandbox} from './sandbox-process';
import {decodeUsbVault, encodeUsbVaultCommand, decodeUsbVaultResult, USB_VAULT_MAX_VAULT, USB_VAULT_MAX_COMMAND, USB_VAULT_MAX_RESPONSE, type UsbVaultOperation, type UsbVault} from './usb-vault-boundary-codec';
const node = '/opt/drivekey/node/bin/node', parser = '/opt/drivekey/drivekey-lifecycle-public-parser.cjs', key = '/opt/drivekey/drivekey-lifecycle-key-worker.cjs';
export async function parseUsbVault(bytes: Buffer) {
  return decodeUsbVault(await runSandbox({node, program: parser, args: ['lifecycle-v3'], inputLimit: 32768, outputLimit: USB_VAULT_MAX_VAULT, timeoutMs: 10000, heapMb: 64}, bytes));
}
export async function isolatedUsbVaultOperation(op: UsbVaultOperation, vault: UsbVault | null, password: string) {
  const input = encodeUsbVaultCommand(op, vault, password);
  try {return decodeUsbVaultResult(await runSandbox({node, program: key, args: [], inputLimit: USB_VAULT_MAX_COMMAND, outputLimit: USB_VAULT_MAX_RESPONSE, timeoutMs: 90000, heapMb: 128}, input), op, vault);}
  finally {input.fill(0);}
}
