#!/usr/bin/python3
"""Boot exact combined-image bytes in a disposable VM with no network devices.

This verifies startup and clean shutdown only; it never counts as physical-device
or funded lifecycle acceptance. The sole writable disk is a fresh image copy.
"""
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import time
from zoneinfo import ZoneInfo
sys.dont_write_bytecode = True


def desktop_ready_record(serial):
    marker = re.search(r'^DRIVEKEY_USB_DESKTOP_READY ', serial, re.MULTILINE)
    if marker is None:
        return None
    # The kernel watchdog and the desktop both write to this serial console.
    # Remove only the two complete clocksource warnings observed in the VM.
    watchdog = (r'\[ *[0-9]{1,8}\.[0-9]{6}\] clocksource: (?:'
                r'timekeeping watchdog on CPU[0-9]{1,4}: hpet wd-wd read-back delay of [0-9]{1,16}ns|'
                r'wd-tsc-wd read-back delay of [0-9]{1,16}ns, clock-skew test skipped!)\r?\n')
    limit = 4096
    fragment = serial[marker.end():marker.end() + limit]
    record, newline, _ = re.sub(watchdog, '', fragment).partition('\n')
    if newline:
        return json.loads(record)
    if len(fragment) == limit:
        raise ValueError('Desktop readiness record exceeded its serial bound')
    return None


def main():
    self_export_only = len(sys.argv) == 6 and sys.argv[5] == '--self-export-only'
    argument_count = len(sys.argv) - int(self_export_only)
    if sys.platform != 'linux' or argument_count not in (3, 4, 5) or sys.argv[2] not in ('bios-usb', 'uefi-usb', 'uefi-secure-usb'):
        raise ValueError('Combined image directory and BIOS/UEFI USB mode required')
    exercise = sys.argv[3] if len(sys.argv) >= 4 else None
    self_transactions = ('owned-self-hinkal-transaction-sign', 'owned-self-hinkal-withdrawal-sign', 'owned-self-hinkal-swap-sign')
    seeded_modes = ('vault-restore', 'vault-setup', 'recipient-export', 'public-trade-sign', 'public-weth-sign', 'robinhood-transfer-sign', 'robinhood-transfer-refuse', 'hinkal-eth-deposit-sign', 'hinkal-usdc-deposit-sign', 'owned-self-hinkal-proof-sign') + self_transactions
    if exercise not in (None, 'vault-create', 'vault-restore', 'vault-create-setup', 'fork-wallet-setup', 'guided-setup') + seeded_modes or (exercise in seeded_modes) != (argument_count == 5):
        raise ValueError('Invalid synthetic vault exercise')
    if self_export_only and (exercise not in self_transactions or sys.argv[2] != 'uefi-secure-usb'):
        raise ValueError('Early return requires the Secure Boot Self transaction signing exercise')
    os.nice(10)
    password = viewing_password = None
    if exercise:
        raw = sys.stdin.buffer.read(129)
        expected_length = 48 if exercise in ('vault-create-setup', 'fork-wallet-setup', 'vault-setup', 'guided-setup') else 24
        if len(raw) != expected_length or any(c not in b'0123456789abcdef' for c in raw): raise ValueError('Synthetic secret must arrive only through bounded stdin')
        password = raw[:24].decode('ascii')
        if exercise in ('vault-create-setup', 'fork-wallet-setup', 'vault-setup', 'guided-setup'): viewing_password = raw[24:].decode('ascii')
        del raw
    project = Path(__file__).resolve().parents[1]
    executed_paths = [Path(__file__), project / 'scripts/test-hinkal-image-boot.py',
                      project / 'scripts/stage-usb-candidate-linux.py', project / 'scripts/build-usb-single-image.py']
    if exercise: executed_paths += [project / 'scripts/usb-vm-vault-exercise.py', project / 'scripts/hinkal-vm-vault-exercise.py']
    executed_hashes = {str(path.relative_to(project)): hashlib.sha256(path.read_bytes()).hexdigest() for path in executed_paths}
    spec = importlib.util.spec_from_file_location('boot_test_helpers', project / 'scripts/test-hinkal-image-boot.py')
    helper = importlib.util.module_from_spec(spec); spec.loader.exec_module(helper)
    sha, sha_range = helper.sha, helper.sha_range
    source = Path(sys.argv[1]).resolve(strict=True); mode = sys.argv[2]
    policy_spec = importlib.util.spec_from_file_location('usb_record_policy', project / 'scripts/stage-usb-candidate-linux.py')
    records = importlib.util.module_from_spec(policy_spec); policy_spec.loader.exec_module(records)
    build = records.strict_record(source / 'image-build.json')
    image = records.strict_record(source / 'single-usb-build.json')
    distribution = records.strict_record(source / 'distribution-build.json')
    predecessor_hashes = {name: sha(source / name) for name in ['image-build.json', 'single-usb-build.json', 'distribution-build.json']}
    if build.get('kind') != 'drivekey-usb-unfunded-image' or build.get('profile') != 'ethereum-solana-hinkal-usb-v1':
        raise ValueError('Exact combined USB profile required')
    if image.get('kind') != 'drivekey-single-usb-candidate-distribution' or image.get('imageId') != build['imageId'] or build['imageId'] != source.name:
        raise ValueError('Wrong exact single-image identity')
    if image.get('imageBuildSha256') != sha(source / 'image-build.json') or image.get('distributionBuildSha256') != sha(source / 'distribution-build.json') or distribution.get('imageBuildSha256') != sha(source / 'image-build.json'):
        raise ValueError('VM predecessor binding differs')
    if image.get('candidateContentsSha256') != build.get('candidateContentsSha256') or image.get('candidateSourceHashes') != build.get('candidateSourceHashes') or image.get('candidateDependencyHashes') != build.get('candidateDependencyHashes') or image.get('bootLayout') != build.get('bootLayout'):
        raise ValueError('VM contents, source or layout binding differs')
    boot_spec = importlib.util.spec_from_file_location('usb_geometry', project / 'scripts/build-usb-single-image.py')
    geometry = importlib.util.module_from_spec(boot_spec); boot_spec.loader.exec_module(geometry)
    if image.get('bootLayout') != geometry.LAYOUT or image.get('bytes') != geometry.LAYOUT['diskImageBytes'] or image.get('imageName') != build['imageId'] + '-single-usb.img':
        raise ValueError('Unexpected disk geometry or filename')
    media_source = source / image['imageName']
    if media_source.is_symlink() or not media_source.is_file() or media_source.stat().st_size != image['bytes'] or sha(media_source) != image['sha256']:
        raise ValueError('Image bytes differ')
    seed_input = Path(os.path.abspath(sys.argv[4])) if exercise in seeded_modes else None
    seed = seed_input.resolve(strict=True) if seed_input else None
    if seed_input and (seed_input != seed or seed_input.is_symlink()): raise ValueError('Canonical non-symlink disposable seed required')
    out = source / ((exercise + '-' if exercise else 'boot-') + mode + '-' + str(time.time_ns())); out.mkdir()
    media = out / 'disposable-boot-usb.img'
    prepared = seed / 'prepared-boot-usb.img' if self_export_only else None
    prepared_copy_used = bool(prepared and prepared.exists())
    if prepared_copy_used:
        if (not seed.name.startswith('vm-seed-') or prepared.is_symlink() or not prepared.is_file()
                or prepared.stat().st_nlink != 1 or prepared.stat().st_dev != out.stat().st_dev
                or prepared.stat().st_size != image['bytes']):
            raise ValueError('Expected an ordinary pre-staged disposable boot copy on the same volume')
        prepared.rename(media)
    else:
        with media.open('xb') as target, media_source.open('rb') as original:
            geometry.mark_new_sparse_file(target)
            geometry.copy_sparse_contents(original, target)
            target.truncate(image['bytes'])
    if sha(media) != image['sha256']: raise ValueError('Disposable boot copy differs before VM startup')
    layout = image['bootLayout']; suffix = layout['exchangeStartBytes'] + layout['exchangeLengthBytes']
    media_target = str(media) + '@@' + str(layout['exchangeStartBytes'])
    seed_hashes = {}; seed_copy_verified = False
    if seed:
        subprocess.run(['/usr/bin/mmd', '-i', media_target, '::/DriveKey'], check=True, capture_output=True)
        if exercise == 'vault-restore':
            if seed.is_symlink() or not seed.is_file() or seed.stat().st_size > 32768: raise ValueError('Invalid encrypted synthetic backup')
            seed_hashes[str(seed)] = sha(seed)
            subprocess.run(['/usr/bin/mcopy', '-n', '-i', media_target, str(seed), '::/DriveKey/vault-multi-backup.json'], check=True, capture_output=True)
            copied = subprocess.check_output(['/usr/bin/mtype', '-i', media_target, '::/DriveKey/vault-multi-backup.json'])
            if hashlib.sha256(copied).hexdigest() != seed_hashes[str(seed)]: raise ValueError('Copied backup differs from captured seed')
        else:
            if seed.is_symlink() or not seed.is_dir(): raise ValueError('Invalid disposable setup seed')
            names = ['vault-multi-encrypted.json', 'vault-multi-backup.json', 'wallet-multi-public.json']
            if exercise == 'recipient-export': names += ['hinkal-enrollment-request.json', 'hinkal-account.json', 'hinkal-viewing-request.json', 'hinkal-viewing-access.json']
            if exercise == 'public-trade-sign': names += ['unsigned-trade-request.json']
            if exercise == 'public-weth-sign': names += ['unsigned-weth-conversion.json']
            if exercise in ('robinhood-transfer-sign', 'robinhood-transfer-refuse'): names += ['unsigned-robinhood-transfer.json']
            if exercise in ('hinkal-eth-deposit-sign', 'hinkal-usdc-deposit-sign'):
                names += ['hinkal-account.json', 'unsigned-hinkal-' + ('eth' if exercise == 'hinkal-eth-deposit-sign' else 'usdc') + '-deposit.json']
            if exercise in ('owned-self-hinkal-withdrawal-sign', 'owned-self-hinkal-swap-sign'):
                stem = exercise.removesuffix('-sign')
                names += ['hinkal-account.json', f'unsigned-{stem}.json', f'{stem}-recovery.json', f'{stem}-transaction-context.json']
            elif exercise in ('owned-self-hinkal-proof-sign', 'owned-self-hinkal-transaction-sign'):
                names += ['hinkal-account.json', 'unsigned-owned-self-hinkal-payment.json', 'owned-self-hinkal-recovery.json']
                if exercise in self_transactions: names += ['owned-self-hinkal-transaction-context.json']
            for name in names:
                leaf = seed / name
                if leaf.is_symlink() or not leaf.is_file() or leaf.stat().st_size > 32768: raise ValueError('Invalid disposable setup leaf')
                seed_hashes[str(leaf)] = sha(leaf)
                subprocess.run(['/usr/bin/mcopy', '-n', '-i', media_target, str(leaf), '::/DriveKey/' + name], check=True, capture_output=True)
                copied = subprocess.check_output(['/usr/bin/mtype', '-i', media_target, '::/DriveKey/' + name])
                if hashlib.sha256(copied).hexdigest() != seed_hashes[str(leaf)]: raise ValueError('Copied setup file differs from captured seed')
        seed_copy_verified = True
    def protected():
        return [sha_range(media, 0, layout['protectedPrefixBytes']), sha_range(media, suffix, media.stat().st_size - suffix)]
    protected_before = protected()
    host_before = {p: sha('/proc/' + p) for p in ['swaps', 'sys/kernel/core_pattern']}
    qmp_path = Path('/tmp') / ('drivekey-usb-qmp-' + str(os.getpid()) + '.sock')
    if qmp_path.exists(): raise ValueError('Existing QMP socket')
    # A readable WSL KVM device does not establish support for nested SMM.
    # Use the verified TCG configuration for the Secure Boot exercises.
    use_kvm = mode != 'uefi-secure-usb' and os.access('/dev/kvm', os.R_OK | os.W_OK)
    accel = 'kvm' if use_kvm else 'tcg'
    args = ['/usr/bin/qemu-system-x86_64', '-machine', 'q35,accel=' + accel,
            '-cpu', 'host' if accel == 'kvm' else 'max', '-m', '3072', '-smp', '2', '-nodefaults',
            '-nic', 'none', '-display', 'none', '-vga', 'std', '-no-reboot',
            '-serial', 'file:' + str(out / 'serial.log'), '-qmp', 'unix:' + str(qmp_path) + ',server=on,wait=off',
            '-device', 'virtio-rng-pci', '-device', 'qemu-xhci,id=xhci', '-device', 'usb-tablet,bus=xhci.0',
            '-rtc', 'base=' + datetime.datetime.now(ZoneInfo('Europe/Warsaw')).strftime('%Y-%m-%dT%H:%M:%S') + ',clock=rt',
            '-drive', 'if=none,id=bootusb,format=raw,file=' + str(media),
            '-device', 'usb-storage,bus=xhci.0,drive=bootusb,bootindex=1', '-boot', 'order=c']
    # R101 tester pack: the Robinhood screens are also pictured at two other display sizes (keyboard-driven, no text reading).
    display_size = os.environ.get('DRIVEKEY_VM_SCREENS', '')
    if display_size:
        if display_size not in ('1024x768', '1920x1080') or exercise not in ('robinhood-transfer-sign', 'robinhood-transfer-refuse'): raise ValueError('Unsupported display size for this exercise')
        at = args.index('-vga'); args[at:at + 2] = ['-device', 'VGA,xres=%s,yres=%s' % tuple(display_size.split('x'))]
    firmware = None
    if mode != 'bios-usb':
        secure = mode == 'uefi-secure-usb'
        code = Path('/usr/share/OVMF/OVMF_CODE_4M.secboot.fd' if secure else '/usr/share/OVMF/OVMF_CODE_4M.fd')
        variables = Path('/usr/share/OVMF/OVMF_VARS_4M.ms.fd' if secure else '/usr/share/OVMF/OVMF_VARS_4M.fd')
        shutil.copyfile(variables, out / 'fresh-vars.fd')
        if secure:
            args[args.index('q35,accel=' + accel)] += ',smm=on'
            args += ['-global', 'driver=cfi.pflash01,property=secure,value=on']
        args += ['-drive', 'if=pflash,format=raw,readonly=on,file=' + str(code),
                 '-drive', 'if=pflash,format=raw,file=' + str(out / 'fresh-vars.fd')]
        firmware = {'codeSha256': sha(code), 'initialVariablesSha256': sha(variables), 'secureBootConfigured': secure}
    (out / 'qemu-argv.json').write_text(json.dumps(args, indent=2) + '\n')
    selected = ready = shutdown = auto_selected = False; diagnostic = None; failure = None; qmp = None; actions = files_verified = None
    start = time.monotonic(); last_serial = ''; read_errors = 0
    with (out / 'qemu.log').open('wb') as log:
        process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        (out / 'process.json').write_text(json.dumps({'pid': process.pid, 'startedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}) + '\n')
        try:
            while process.poll() is None:
                if time.monotonic() - start > (1800 if exercise else 360): raise TimeoutError('Combined USB exercise exceeded its fixed limit')
                if qmp is None and qmp_path.exists(): qmp = helper.Qmp(qmp_path)
                try: last_serial = (out / 'serial.log').read_text(errors='replace')
                except OSError: read_errors += 1
                if 'DRIVEKEY_INTERACTIVE_STOPPED' in last_serial or 'DRIVEKEY_INTERACTIVE_EARLY_FAILURE' in last_serial:
                    raise RuntimeError('Guest failed closed during startup')
                if 'DRIVEKEY_STORAGE_AUTO_SELECTED' in last_serial and not selected:
                    # The stick's own data partition was the only eligible volume: no prompt is shown.
                    selected = auto_selected = True
                if 'DRIVEKEY_STORAGE_PICKER_READY' in last_serial and not selected:
                    qmp.picture(out, 'usb-picker'); qmp.key('tab'); time.sleep(.3); qmp.key('ret'); selected = True   # nothing is focused until Tab
                if 'DRIVEKEY_USB_DESKTOP_READY ' in last_serial and not ready:
                    diagnostic = desktop_ready_record(last_serial)
                    if diagnostic is None:
                        time.sleep(.2); continue
                    if diagnostic.get('profile') != build['profile'] or diagnostic.get('imageId') != build['imageId'] or diagnostic.get('contentsSha256') != build['candidateContentsSha256'] or diagnostic.get('uid') != 1000 or diagnostic.get('fundingReady') is not False:
                        raise RuntimeError('Wrong actual desktop identity')
                    time.sleep(.5); qmp.picture(out, 'combined-usb-desktop'); ready = True
                    if exercise:
                        exercise_spec = importlib.util.spec_from_file_location('usb_vault_exercise', project / 'scripts/usb-vm-vault-exercise.py')
                        testing = importlib.util.module_from_spec(exercise_spec); exercise_spec.loader.exec_module(testing)
                        actions = testing.exercise(qmp, out, exercise, password, viewing_password,
                                                   self_export_only=self_export_only)
                    # An exercise may already have shut the desktop down with its own on-screen button; the
                    # shortcut is sent only when the guest has not reported a shutdown yet.
                    try: reported = 'DRIVEKEY_INTERACTIVE_SHUTDOWN' in (out / 'serial.log').read_text(errors='replace')
                    except OSError: reported = False
                    if not reported: qmp.key('ctrl-alt-q')
                    shutdown = True
                time.sleep(.2)
            if process.returncode != 0 or not selected or not ready: raise RuntimeError('Guest did not complete actual combined desktop startup')
        except Exception as error:
            failure = str(error)
            if qmp:
                try: qmp.picture(out, 'failure-screen')
                except Exception: pass
        finally:
            if process.poll() is None:
                process.terminate()
                try: process.wait(timeout=5)
                except subprocess.TimeoutExpired: process.kill(); process.wait()
            if qmp: qmp.close()
    try: last_serial = (out / 'serial.log').read_text(errors='replace')
    except OSError: read_errors += 1
    clean = '"shutdownPassed": true' in last_serial
    if exercise and failure is None and clean:
        try: files_verified = testing.extract(media_target, out, exercise, seed)
        except Exception as error: failure = str(error)
    password = viewing_password = None
    secure_enforced = 'secureboot: Secure boot enabled' in last_serial and 'Kernel is locked down' in last_serial
    if mode == 'uefi-secure-usb' and not secure_enforced and failure is None:
        failure = 'No evidence of Secure Boot enforcement and kernel lockdown'
    host_after = {p: sha('/proc/' + p) for p in host_before}
    unchanged = protected() == protected_before and sha(media_source) == image['sha256']
    code_unchanged = all(sha(project / name) == digest for name, digest in executed_hashes.items())
    predecessors_unchanged = all(sha(source / name) == digest for name, digest in predecessor_hashes.items())
    seed_unchanged = all(sha(name) == digest for name, digest in seed_hashes.items())
    if not seed_unchanged: failure = 'Disposable seed changed during VM execution'
    if not code_unchanged or not predecessors_unchanged: failure = 'VM runner or predecessor changed during execution'
    result = {'pass': failure is None and clean and unchanged and host_before == host_after,
              'mode': mode, 'failure': failure, 'imageSha256': image['sha256'], 'actualDesktop': diagnostic,
              'imageBuildSha256': predecessor_hashes['image-build.json'], 'singleUsbBuildSha256': predecessor_hashes['single-usb-build.json'],
              'candidateContentsSha256': image['candidateContentsSha256'], 'candidateSourceHashes': image['candidateSourceHashes'],
              'candidateDependencyHashes': image['candidateDependencyHashes'],
              'usbPickerUsed': selected and not auto_selected, 'exchangeAutoSelected': auto_selected,
              'cleanShutdown': clean, 'shutdownRequested': shutdown,
              'protectedExtentsPreserved': unchanged, 'hostPolicyUnchanged': host_before == host_after,
              'firmware': firmware, 'secureBootEnforced': secure_enforced,
              'initramfsAuthenticatedBySecureBoot': False, 'physicalOfflineHardwareValidated': False,
              'mainnetQualification': False, 'fundingReady': False, 'accelerator': accel,
              'elapsedSeconds': round(time.monotonic() - start, 2), 'readErrorsRetried': read_errors,
              'runnerSha256': executed_hashes['scripts/test-usb-image-boot.py'],
              'helperSha256': executed_hashes['scripts/test-hinkal-image-boot.py'], 'executedSourceHashes': executed_hashes,
              'runnerCodeUnchanged': code_unchanged, 'predecessorsUnchanged': predecessors_unchanged,
              'seedHashes': seed_hashes, 'seedCopyVerified': seed_copy_verified, 'seedUnchanged': seed_unchanged}
    result.update(vaultExercise=exercise, selfExportOnly=self_export_only, preparedBootCopyUsed=prepared_copy_used, desktopActions=actions, filesVerified=files_verified,
                  syntheticPasswordPersisted=False, productionCredentialsUsed=False)
    (out / 'result.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({'output': str(out), **result}), flush=True)
    return 0 if result['pass'] else 1


if __name__ == '__main__': raise SystemExit(main())
