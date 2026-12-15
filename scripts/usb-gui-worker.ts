import {readFile} from 'node:fs/promises';
import {candidateLaunchCheck} from './candidate-launch-check';
import {assertCliSecretPolicy} from '../offline-signer/cli-terminal';
import {readBoundedPipe} from '../offline-signer/bounded-pipe';
import {assertCombinedUsbInstallation, parseInstalledUsbManifest, USB_PROFILE, USB_SCOPES} from '../offline-signer/usb-profile';
import {decodeCombinedUsbCommand, dispatchCombinedUsbCommand, safeCombinedUsbError} from '../offline-signer/usb-dispatch';
import {usbStartupFailure, type UsbStartupPhase} from './usb-startup-diagnostic';

let startupPhase: UsbStartupPhase = 'invocation';
let startupLaunch: ReturnType<typeof candidateLaunchCheck> | undefined;

async function main() {
  if (process.platform !== 'linux' || !(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '--diagnose'))) throw Error('Invalid USB broker invocation.');
  startupPhase = 'core-policy'; await assertCliSecretPolicy();
  startupPhase = 'inventory'; const launch = startupLaunch = candidateLaunchCheck();
  if (!launch.passed) throw Error('USB startup inventory check failed.');
  startupPhase = 'profile'; const marker = await readFile('/etc/drivekey-usb-profile', 'utf8');
  const rawManifest = await readFile('/opt/drivekey/candidate-contents.json');
  if (rawManifest.length > 16 * 1024 * 1024) throw Error('USB manifest exceeds limit.');
  const manifest = assertCombinedUsbInstallation(marker, parseInstalledUsbManifest(rawManifest));
  startupPhase = 'complete';
  if (process.argv[2] === '--diagnose') {
    process.stdout.write(JSON.stringify({kind: 'drivekey-usb-broker', profile: USB_PROFILE, allowedScopes: USB_SCOPES, launchPassed: true, inputRead: false,
      bridgeSupported: false, fundingReady: false})); return;
  }
  const bytes = await readBoundedPipe(process.stdin, 65536);
  try {process.stdout.write(JSON.stringify(await dispatchCombinedUsbCommand(decodeCombinedUsbCommand(bytes), '/mnt/drivekey/DriveKey', manifest)));}
  finally {bytes.fill(0);}
}
main().catch(error => {
  process.stdout.write(JSON.stringify(process.argv[2] === '--diagnose' ? usbStartupFailure(startupPhase, startupLaunch)
    : {ok: false, error: safeCombinedUsbError(error), fundingReady: false})); process.exitCode = 1;
});
