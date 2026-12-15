#!/usr/bin/python3
"""Boot exact Hinkal ISO bytes with one disposable virtual USB and no network."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
from zoneinfo import ZoneInfo
from PIL import Image, ImageChops

def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as handle:
        for block in iter(lambda: handle.read(1048576), b''): h.update(block)
    return h.hexdigest()

def sha_range(path, offset, length):
    h = hashlib.sha256()
    with Path(path).open('rb') as handle:
        handle.seek(offset)
        while length:
            block = handle.read(min(length, 1048576))
            if not block: raise ValueError('Short protected extent')
            h.update(block); length -= len(block)
    return h.hexdigest()

class Qmp:
    def __init__(self, path):
        self.socket = socket.socket(socket.AF_UNIX); self.socket.settimeout(15); self.socket.connect(str(path)); self.file = self.socket.makefile('rwb'); self.file.readline(); self.command('qmp_capabilities')
    def command(self, name, arguments=None):
        self.file.write((json.dumps({'execute': name, 'arguments': arguments or {}, 'id': name}) + '\n').encode()); self.file.flush()
        while True:
            response = json.loads(self.file.readline())
            if response.get('id') == name:
                if 'error' in response: raise ValueError(response['error'])
                return response.get('return')
    def key(self, value): self.command('human-monitor-command', {'command-line': 'sendkey ' + value})
    def picture(self, directory, name):
        raw = directory / (name + '.ppm'); self.command('screendump', {'filename': str(raw)}); Image.open(raw).save(directory / (name + '.png'))
    def close(self): self.file.close(); self.socket.close()

def main():
    source = Path(sys.argv[1]).resolve(strict=True); mode = sys.argv[2]
    usb_boot = mode.endswith('-usb')
    firmware_mode = mode[:-4] if usb_boot else mode
    exercise = sys.argv[3] if len(sys.argv) >= 4 else None
    seed = Path(sys.argv[4]).resolve(strict=True) if len(sys.argv) == 5 else None
    if len(sys.argv) not in (3, 4, 5) or firmware_mode not in ('bios', 'uefi', 'uefi-secure') or exercise not in (None, 'create', 'restore', 'setup', 'pilot', 'requests', 'reject-requests', 'expired-requests') or (exercise in ('restore', 'setup', 'pilot', 'requests', 'reject-requests', 'expired-requests')) != (seed is not None): raise ValueError('Invalid image boot exercise')
    distribution = json.loads((source / 'distribution-build.json').read_text()); iso = source / distribution['isoName']
    single_usb = distribution.get('singleUsb', False)
    if single_usb and not usb_boot: raise ValueError('Single-USB images must be tested as USB devices')
    if distribution['kind'] != 'drivekey-hinkal-unsigned-distribution' or sha(iso) != distribution['sha256']: raise ValueError('Wrong ISO bytes')
    out = source / (('vault-' + exercise + '-' if exercise else 'boot-') + mode + '-' + str(time.time_ns())); out.mkdir()
    media = out / ('disposable-boot-usb.img' if single_usb else 'disposable-usb.img')
    if single_usb:
        shutil.copyfile(iso, media)
        layout = distribution['bootLayout']
        media_target = str(media) + '@@' + str(layout['exchangeStartBytes'])
        suffix_start = layout['exchangeStartBytes'] + layout['exchangeLengthBytes']
        protected_before = [sha_range(media, 0, layout['protectedPrefixBytes']), sha_range(media, suffix_start, media.stat().st_size - suffix_start)]
    else:
        with media.open('xb') as handle: handle.truncate(64 * 1024 * 1024)
        subprocess.run(['/usr/sbin/mkfs.vfat', '-F', '32', '-n', 'HINKALTEST', str(media)], check=True, capture_output=True)
        media_target = str(media)
    expired_inputs = None
    if exercise == 'expired-requests':
        account = json.loads((seed / 'hinkal-account.json').read_text())
        wallet = json.loads((seed / 'wallet-multi-public.json').read_text())
        expired_inputs = []
        for kind in ('payment', 'swap'):
            request = json.loads((seed / ('unsigned-hinkal-' + kind + '.json')).read_text())
            expires = request['intent']['expiresAtMs']
            if type(expires) is not int or not 0 <= request['intent']['createdAtMs'] < expires < int(time.time() * 1000) - 3600000:
                raise ValueError('Expired-request fixture must be expired by more than one hour')
            if request['owner'] != account['owner'] or request['owner'] != wallet['evmAddress'] or request['deviceId'] != account['deviceId'] or request['deviceId'] != wallet['deviceId']:
                raise ValueError('Expired request belongs to another fixture identity')
            expired_inputs.append({'kind': kind, 'expiresAtMs': expires, 'fileSha256': sha(seed / ('unsigned-hinkal-' + kind + '.json')),
                'syntheticProvider': True, 'validProductionSignatureProven': False})
    if seed:
        subprocess.run(['/usr/bin/mmd', '-i', media_target, '::/DriveKey'], check=True, capture_output=True)
        names = ['vault-multi-encrypted.json', 'vault-multi-backup.json', 'wallet-multi-public.json']
        if exercise == 'pilot': names += ['hinkal-account.json', 'hinkal-pilot-request.json']
        if exercise in ('requests', 'reject-requests', 'expired-requests'): names += ['hinkal-account.json', 'unsigned-hinkal-payment.json', 'unsigned-hinkal-swap.json']
        inputs = [(seed / name, name) for name in names] if exercise in ('setup', 'pilot', 'requests', 'reject-requests', 'expired-requests') else [(seed, 'vault-multi-backup.json')]
        for path, name in inputs:
            if path.stat().st_size > 32768 or not path.is_file(): raise ValueError('Invalid synthetic vault input')
            subprocess.run(['/usr/bin/mcopy', '-n', '-i', media_target, str(path), '::/DriveKey/' + name], check=True, capture_output=True)
    qmp_path = Path('/tmp') / ('hinkal-qmp-' + str(os.getpid()) + '.sock')
    if qmp_path.exists(): raise ValueError('QMP socket path already exists')
    accelerator = 'kvm' if os.access('/dev/kvm', os.R_OK | os.W_OK) else 'tcg'
    args = ['/usr/bin/qemu-system-x86_64', '-machine', 'q35,accel=' + accelerator, '-cpu', 'host' if accelerator == 'kvm' else 'max',
            '-m', '3072', '-smp', '2', '-nodefaults', '-nic', 'none', '-display', 'none', '-vga', 'std', '-no-reboot',
            '-serial', 'file:' + str(out / 'serial.log'), '-qmp', 'unix:' + str(qmp_path) + ',server=on,wait=off',
            '-device', 'virtio-rng-pci', '-device', 'qemu-xhci,id=xhci', '-device', 'usb-tablet,bus=xhci.0',
            '-rtc', 'base=' + datetime.datetime.now(ZoneInfo('Europe/Warsaw')).strftime('%Y-%m-%dT%H:%M:%S') + ',clock=rt']
    if not single_usb:
        args += ['-drive', 'if=none,id=exchange,format=raw,file=' + str(media), '-device', 'usb-storage,bus=xhci.0,drive=exchange']
    if usb_boot:
        boot_media = media if single_usb else out / 'disposable-boot-usb.img'
        if not single_usb:
            shutil.copyfile(iso, boot_media)
            with boot_media.open('r+b') as handle: handle.truncate(max(256 * 1024 * 1024, iso.stat().st_size))
        args += ['-drive', 'if=none,id=bootusb,format=raw,file=' + str(boot_media),
                 '-device', 'usb-storage,bus=xhci.0,drive=bootusb,bootindex=1', '-boot', 'order=c']
    else:
        args += ['-cdrom', str(iso), '-boot', 'order=d']
    firmware = None
    if firmware_mode in ('uefi', 'uefi-secure'):
        secure = firmware_mode == 'uefi-secure'
        code = Path('/usr/share/OVMF/OVMF_CODE_4M.secboot.fd' if secure else '/usr/share/OVMF/OVMF_CODE_4M.fd')
        variables = Path('/usr/share/OVMF/OVMF_VARS_4M.ms.fd' if secure else '/usr/share/OVMF/OVMF_VARS_4M.fd')
        shutil.copyfile(variables, out / 'fresh-vars.fd')
        if secure:
            args[args.index('q35,accel=' + accelerator)] += ',smm=on'
            args += ['-global', 'driver=cfi.pflash01,property=secure,value=on']
        args += ['-drive', 'if=pflash,format=raw,readonly=on,file=' + str(code), '-drive', 'if=pflash,format=raw,file=' + str(out / 'fresh-vars.fd')]
        firmware = {'codeSha256': sha(code), 'initialVariablesSha256': sha(variables), 'secureBootConfigured': secure,
                    'secureBootEnforced': False}
    (out / 'qemu-argv.json').write_text(json.dumps(args, indent=2) + '\n')
    before = {name: sha('/proc/' + name) for name in ['swaps', 'sys/kernel/core_pattern']}
    start = time.monotonic(); log = (out / 'qemu.log').open('wb'); process = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
    qmp = None; selected = ready = False; failure = None; shutdown_sent = None; actions = None; files_verified = None; cursor_verified = None
    observed_serial = ''; observation_read_errors = 0
    def read_serial():
        nonlocal observed_serial, observation_read_errors
        try:
            observed_serial = (out / 'serial.log').read_text(errors='replace')
        except OSError:
            # Concurrent DrvFS reads can briefly return ENODATA. Retain the
            # prior observation and poll this same live process again.
            observation_read_errors += 1
        return observed_serial
    try:
        while process.poll() is None:
            if time.monotonic() - start > (1800 if exercise else 180 if usb_boot else 600): raise TimeoutError('Boot exercise exceeded limit')
            if qmp is None and qmp_path.exists(): qmp = Qmp(qmp_path)
            serial = read_serial()
            if 'DRIVEKEY_INTERACTIVE_STOPPED' in serial: raise RuntimeError('Guest startup stopped; inspect serial.log')
            if 'DRIVEKEY_STORAGE_PICKER_READY' in serial and not selected:
                qmp.picture(out, 'usb-picker'); qmp.key('down'); time.sleep(.3); qmp.key('ret'); selected = True
            if 'DRIVEKEY_HINKAL_DESKTOP_READY' in serial and not ready:
                time.sleep(.5); qmp.picture(out, 'hinkal-desktop'); ready = True
                if json.loads((source / 'image-build.json').read_text()).get('cursorPatch'):
                    with Image.open(out / 'hinkal-desktop.png') as screen:
                        width, height = screen.size
                    for index, y in enumerate((40, 100)):
                        qmp.command('input-send-event', {'events': [
                            {'type': 'abs', 'data': {'axis': 'x', 'value': round((width - 60) * 32767 / (width - 1))}},
                            {'type': 'abs', 'data': {'axis': 'y', 'value': round(y * 32767 / (height - 1))}}]})
                        time.sleep(.4); qmp.picture(out, 'cursor-' + str(index))
                    with Image.open(out / 'cursor-0.png') as first, Image.open(out / 'cursor-1.png') as second:
                        box = ImageChops.difference(first.convert('RGB'), second.convert('RGB')).getbbox()
                    cursor_verified = bool(box and box[0] >= width - 65 and box[2] <= width - 10 and box[1] >= 35 and box[3] <= 145)
                    if not cursor_verified:
                        raise RuntimeError('Software cursor did not visibly move in guest framebuffer: ' + str(box))
                if exercise:
                    import importlib.util
                    spec = importlib.util.spec_from_file_location('vault_exercise', Path(__file__).with_name('hinkal-vm-vault-exercise.py'))
                    testing = importlib.util.module_from_spec(spec); spec.loader.exec_module(testing)
                    actions = testing.exercise(qmp, out, exercise)
                qmp.key('ctrl-alt-q'); shutdown_sent = time.monotonic()
            if shutdown_sent and time.monotonic() - shutdown_sent > 90: raise TimeoutError('Desktop shutdown did not complete')
            time.sleep(.2)
        if process.returncode != 0 or not selected or not ready: raise RuntimeError('Guest exited without complete Hinkal desktop acceptance')
    except Exception as error:
        if qmp:
            try: qmp.picture(out, 'failure-screen')
            except Exception: pass
        failure = str(error)
        if qmp:
            try: qmp.picture(out, 'failure')
            except Exception: pass
    finally:
        if process.poll() is None:
            process.terminate()
            try: process.wait(timeout=5)
            except subprocess.TimeoutExpired: process.kill(); process.wait()
        if qmp: qmp.close()
        log.close()
    serial = read_serial()
    if firmware_mode == 'uefi-secure':
        firmware['secureBootEnforced'] = 'secureboot: Secure boot enabled' in serial and 'Kernel is locked down' in serial
        if not firmware['secureBootEnforced'] and failure is None:
            failure = 'Guest did not prove Secure Boot and kernel lockdown'
    clean = '"shutdownPassed": true' in serial
    if exercise and failure is None and clean:
        try: files_verified = testing.extract(media_target, out, exercise, seed)
        except Exception as error: failure = str(error)
    protected_preserved = None
    if single_usb:
        protected_preserved = protected_before == [sha_range(media, 0, layout['protectedPrefixBytes']), sha_range(media, suffix_start, media.stat().st_size - suffix_start)]
        if not protected_preserved: failure = 'Protected boot extents changed'
    after = {name: sha('/proc/' + name) for name in before}
    result = {'pass': failure is None and clean and before == after, 'mode': mode, 'isoSha256': sha(iso), 'accelerator': accelerator,
              'usbPickerUsed': selected, 'actualHinkalDesktop': ready, 'cleanShutdown': clean, 'failure': failure,
              'elapsedSeconds': round(time.monotonic() - start, 2), 'firmware': firmware, 'hostPolicyUnchanged': before == after,
              'observationReadErrorsRetried': observation_read_errors,
              'softwareCursorMovementVerified': cursor_verified,
              'vaultExercise': exercise, 'desktopActions': actions, 'filesVerified': files_verified, 'expiredInputs': expired_inputs,
              'bootRunnerSha256': sha(Path(__file__)), 'desktopExerciseSha256': sha(Path(__file__).with_name('hinkal-vm-vault-exercise.py')),
              'syntheticMediaOnly': True, 'physicalUsbValidated': False, 'fundingReady': False}
    result.update(singleUsb=single_usb, usbStorageDevices=1 if single_usb else 2 if usb_boot else 1,
                  protectedBootExtentsPreserved=protected_preserved)
    (out / 'result.json').write_text(json.dumps(result, indent=2) + '\n'); print(json.dumps({'output': str(out), **result}), flush=True)
    return 0 if result['pass'] else 1

if __name__ == '__main__': raise SystemExit(main())
