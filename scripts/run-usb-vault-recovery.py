"""Two actual offline VM boots sharing only an encrypted backup and an ephemeral
stdin secret kept within this test process. No protected/user wallet is opened.
"""
import hashlib
import json
from pathlib import Path
import secrets
import subprocess
import sys
import time

if len(sys.argv) not in (2, 3):
    raise ValueError('Combined image directory and optional VM boot mode required')
source = Path(sys.argv[1]).resolve(strict=True)
boot_mode = sys.argv[2] if len(sys.argv) == 3 else 'bios-usb'
if boot_mode not in ('bios-usb', 'uefi-usb', 'uefi-secure-usb'):
    raise ValueError('Unknown VM boot mode')
runner = Path(__file__).with_name('test-usb-image-boot.py')
password = secrets.token_hex(12).encode('ascii')
reports = []
for mode in ['vault-create', 'vault-restore']:
    args = [sys.executable, '-B', str(runner), str(source), boot_mode, mode]
    if mode == 'vault-restore': args += [str(Path(reports[0]['output']) / 'exchange-files/vault-multi-backup.json')]
    result = subprocess.run(args, input=password, capture_output=True, timeout=1900)
    record = json.loads(result.stdout.decode().splitlines()[-1]) if result.stdout else {'pass': False, 'failure': 'Runner returned no bounded report'}
    reports.append(record)
    print(json.dumps({'mode': mode, 'pass': record['pass'], 'output': record.get('output'), 'failure': record.get('failure')}), flush=True)
    if result.returncode or not record['pass']: break
password = None
boots_passed = len(reports) == 2 and all(row['pass'] for row in reports)
vault_matches = identity_matches = False
if boots_passed:
    original, restored = [Path(row['output']) / 'exchange-files' for row in reports]
    backup = (original / 'vault-multi-backup.json').read_bytes()
    vault_matches = all((restored / name).read_bytes() == backup
                        for name in ('vault-multi-encrypted.json', 'vault-multi-backup.json'))
    identity = 'wallet-multi-public.json'
    identity_matches = (original / identity).read_bytes() == (restored / identity).read_bytes()
passed = boots_passed and vault_matches and identity_matches
report = {'pass': passed, 'actualVmBoots': len(reports), 'bootMode': boot_mode, 'steps': reports,
          'encryptedVaultPreservedAcrossRestart': vault_matches, 'publicIdentityPreservedAcrossRestart': identity_matches,
          'ephemeralPasswordWrittenToDisk': False, 'productionCredentialsUsed': False,
          'mainnetQualification': False, 'physicalHardwareQualification': False,
          'driverSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
out = source / ('vault-recovery-' + str(time.time_ns()) + '.json')
out.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({'pass': passed, 'report': str(out)}), flush=True)
raise SystemExit(0 if passed else 1)
