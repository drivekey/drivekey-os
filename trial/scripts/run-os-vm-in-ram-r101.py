# R97 test copy of work/redesign-r1/run-os-vm-in-ram.py. Changes: 'vault-create' and the four legacy Advanced-tool
# exercises ('vault-create-setup', 'fork-wallet-setup', 'vault-setup', 'recipient-export') are also allowed.
# 'vault-setup' and 'recipient-export' need a seed that test-usb-image-boot.py copies to the exchange disk before boot.
# That seed is a throw-away wallet made by a first boot of the same image inside this invocation, with the same stdin
# secret (the secret never leaves this process). 'recipient-export' therefore reads 48 characters: its first boot
# ('vault-create-setup') needs the viewing secret; the recipient boot itself receives only the first 24.
"""Stage unchanged public image bytes in RAM; retain the existing VM's evidence."""
from pathlib import Path
import hashlib
import json
import lzma
import shutil
import subprocess
import sys
import time

source = Path(sys.argv[1]).resolve(strict=True)
image = Path(sys.argv[2]).resolve(strict=True)
destination = Path(sys.argv[3]).resolve(strict=True)
exercise = sys.argv[4]
boot_modes = {'boot-bios': 'bios-usb', 'boot-uefi': 'uefi-usb', 'boot-secure': 'uefi-secure-usb'}
signing_modes = {'public-trade-sign': 'uefi-usb', 'public-trade-sign-secure': 'uefi-secure-usb'}
robinhood_modes = ('robinhood-transfer-sign', 'robinhood-transfer-refuse')     # R101 trial: seeded, plain UEFI boot
secure_exercises = {name + '-secure': name for name in ('public-weth-sign', 'hinkal-eth-deposit-sign', 'hinkal-usdc-deposit-sign', 'owned-self-hinkal-transaction-sign', 'owned-self-hinkal-withdrawal-sign', 'owned-self-hinkal-swap-sign')}
self_modes = {name for name in secure_exercises if name.startswith('owned-self-')}
viewing_exercises = ('guided-setup', 'vault-create-setup', 'fork-wallet-setup', 'vault-setup')    # 48 characters: wallet secret, then viewing secret
prerequisites = {'vault-setup': 'vault-create', 'recipient-export': 'vault-create-setup'}        # seeded exercise: the boot that makes its seed
if exercise not in ('guided-setup', 'vault-create', 'vault-restore', 'vault-create-setup', 'fork-wallet-setup', 'vault-setup', 'recipient-export', *signing_modes, *robinhood_modes, *secure_exercises, *boot_modes):
    raise ValueError('Only startup and disposable setup, restore and trade-sign exercises are enabled')
seed = Path(sys.argv[5]).resolve(strict=True) if exercise in (*signing_modes, *robinhood_modes, *secure_exercises, 'vault-restore') else None
if exercise in (*signing_modes, *robinhood_modes, *secure_exercises) and (not seed.is_dir() or not seed.name.startswith('vm-seed-')):
    raise ValueError('A dedicated disposable seed directory is required')
if exercise=='vault-restore' and (not seed.is_file() or seed.name!='vault-multi-backup.json' or seed.stat().st_size>32768):
    raise ValueError('Only the generated encrypted test backup may seed restoration')
record = json.loads((image / 'single-usb-build.json').read_text())
if record['imageId'] != image.name or record['imageName'] != image.name + '-single-usb.img':
    raise ValueError('Unexpected public image identity')
scratch = Path('/dev/shm') / ('drivekey-redesign-vm-' + str(time.time_ns()))
staged = scratch / image.name
staged.mkdir(parents=True, mode=0o700)
for name in ('image-build.json', 'distribution-build.json', 'single-usb-build.json'):
    shutil.copyfile(image / name, staged / name)
if (image/record['imageName']).exists():
    shutil.copyfile(image/record['imageName'],staged/record['imageName'])
else:
    compressed=json.loads((image/'compressed-image.json').read_text())
    if compressed['filename']!='drivekey-redesign-r1-compact-1GiB.img.xz' or compressed['expandedSHA256']!=record['sha256'] or compressed['expandedBytes']!=record['bytes']:
        raise ValueError('Compressed image metadata differs from original builder')
    archive=image/compressed['filename']
    if archive.stat().st_size!=compressed['bytes'] or archive.stat().st_size>256*1024*1024:
        raise ValueError('Compressed image size differs or exceeds bound')
    with archive.open('rb') as check:
        if hashlib.file_digest(check,'sha256').hexdigest()!=compressed['sha256']:
            raise ValueError('Compressed image bytes differ')
    count=0;digest=hashlib.sha256()
    with lzma.open(archive,'rb') as src,(staged/record['imageName']).open('xb') as dst:
        while chunk:=src.read(1024*1024):
            count+=len(chunk)
            if count>record['bytes']:raise ValueError('Decompression exceeded fixed image bound')
            digest.update(chunk);dst.write(chunk)
    if count!=record['bytes'] or digest.hexdigest()!=record['sha256']:
        raise ValueError('Decompressed image differs')
secret = None
if exercise not in boot_modes:
    secret = sys.stdin.buffer.read(49)
    two_secrets = exercise in viewing_exercises or prerequisites.get(exercise) in viewing_exercises
    if len(secret) != (48 if two_secrets else 24) or any(value not in b'0123456789abcdef' for value in secret):
        raise ValueError('Only bounded disposable passphrases may arrive on stdin')
def secret_for(name):
    # test-usb-image-boot.py takes exactly 48 characters for an exercise with a viewing secret and exactly 24 otherwise.
    return secret if name in viewing_exercises else secret[:24]
started = time.time()
runner = ['python3', '-B', str(source / 'scripts/test-usb-image-boot.py'), str(staged)]
prerequisite = prerequisites.get(exercise); prior = None
if prerequisite:
    # First boot: the throw-away wallet is created through the real desktop. Its extracted exchange files are the seed.
    prior = subprocess.run([*runner, 'uefi-usb', prerequisite], input=secret_for(prerequisite), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try: report = json.loads(prior.stdout.decode().splitlines()[-1])
    except (ValueError, IndexError): report = {}
    if prior.returncode == 0 and isinstance(report, dict) and report.get('pass') is True:
        made = Path(str(report.get('output'))).resolve(strict=True)
        if made.parent != staged or not (made / 'exchange-files').is_dir(): raise ValueError('Unexpected prerequisite evidence location')
        seed = made / 'exchange-files'
if prerequisite and seed is None:
    result = prior          # the first boot did not pass: its report is the outcome, and the seeded boot is not attempted
else:
    args = [*runner, 'uefi-secure-usb' if exercise in secure_exercises else boot_modes.get(exercise, signing_modes.get(exercise, 'uefi-usb'))]
    if exercise not in boot_modes:
        args.append(secure_exercises.get(exercise, 'public-trade-sign' if exercise in signing_modes else exercise))
    if seed is not None:
        args.append(str(seed))
    if exercise in self_modes:
        args.append('--self-export-only')
    result = subprocess.run(args, input=None if exercise in boot_modes else secret_for(exercise),
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
secret = None
retained = destination / ('ram-vm-' + scratch.name.removeprefix('drivekey-redesign-vm-'))
retained.mkdir()
(retained / 'runner-stdout.log').write_bytes(result.stdout)
(retained / 'runner-stderr.log').write_bytes(result.stderr)
if prior is not None and prior is not result:
    (retained / 'prerequisite-stdout.log').write_bytes(prior.stdout)
    (retained / 'prerequisite-stderr.log').write_bytes(prior.stderr)
for child in staged.iterdir():
    if child.is_dir():
        shutil.copytree(child, retained / child.name,
                        ignore=shutil.ignore_patterns('disposable-boot-usb.img'))
        for copied in (retained / child.name).rglob('*'):
            if copied.is_file():
                original = child / copied.relative_to(retained / child.name)
                with copied.open('rb') as a, original.open('rb') as b:
                    if hashlib.file_digest(a, 'sha256').digest() != hashlib.file_digest(b, 'sha256').digest():
                        raise ValueError('Retained VM evidence copy differs')
removed_scratch = False
if result.returncode == 0:
    # Only this invocation's new RAM scratch is removed after evidence readback.
    # Previously retained Windows test disks and owner USBs are never touched.
    if scratch.is_symlink() or scratch.resolve().parent != Path('/dev/shm') or not scratch.name.startswith('drivekey-redesign-vm-'):
        raise ValueError('Unexpected RAM scratch location')
    shutil.rmtree(scratch)
    removed_scratch = True
summary = {'kind': 'drivekey-unchanged-image-ram-vm', 'exitCode': result.returncode,
           'exercise': exercise, 'prerequisiteExercise': prerequisite,
           'prerequisitePassed': None if prerequisite is None else seed is not None,
           'imageSha256': record['sha256'], 'sourceImage': str(image / record['imageName']),
           'retainedEvidence': str(retained), 'elapsedSeconds': round(time.time() - started, 2),
           'scratchDiskRetainedOnWindows': False, 'passphrasesPersisted': False}
summary['successfulRamScratchRemovedAfterEvidenceReadback'] = removed_scratch
(retained / 'ram-run.json').write_text(json.dumps(summary, indent=2) + '\n')
print(json.dumps(summary), flush=True)
sys.exit(result.returncode)
