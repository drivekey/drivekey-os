#!/usr/bin/python3
"""Stage a separate combined USB from an inventoried historical display runtime.

The workspace is RAM backed. Nothing writes a block device or changes host policy.
Historical executable product workers are removed before the new fixed payload is
installed. The unsigned manifest provides consistency, not authenticated boot.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
sys.dont_write_bytecode = True

BASE = Path('/opt/drivekey-hinkal-images/interactive-20261025-r1792970000001/rootfs')
BASE_MANIFEST_SHA256 = '61fdd555573421e6148dd55133b6bf5fbd274f588d12446d86dfe6774e257937'
STAGES = Path('/dev/shm/drivekey-usb-stages')
WORKERS = {'drivekey-customer-enrollment-key-worker.cjs', 'drivekey-customer-enrollment-public-parser.cjs', 'drivekey-gui-worker.cjs', 'drivekey-lifecycle-key-worker.cjs', 'drivekey-lifecycle-public-parser.cjs', 'drivekey-hinkal-proof-worker.cjs', 'drivekey-hinkal-proof-preparation-key-worker.cjs', 'drivekey-hinkal-owned-self-public-parser.cjs'} | {
    'drivekey-hinkal-' + kind + '-' + role + '.cjs'
    for kind in ['enrollment', 'viewing', 'recipient', 'payment', 'swap', 'withdrawal', 'usdc-deposit', 'eth-deposit'] for role in ['public-parser', 'key-worker']
} | {'drivekey-cctp-direct-' + role + '.cjs' for role in ['public-parser','key-worker']} | {'drivekey-' + kind + '-' + role + '.cjs'
     for kind in ['eth-native', 'eth-trade', 'weth-conversion', 'lifi', 'robinhood-transfer'] for role in ['public-parser', 'key-worker']}
PAYLOAD_PATHS = {'opt/drivekey/' + name for name in WORKERS} | {
    'opt/drivekey/' + name for name in ['drivekey_customer_enrollment.py', 'drivekey_setup.py', 'drivekey_design_tokens.py', 'drivekey_usb_desktop.py', 'drivekey_usb_transaction.py', 'drivekey_robinhood_transaction.py',
        'drivekey_hinkal_enrollment.py', 'drivekey_hinkal_viewing.py', 'drivekey_hinkal_recipient.py', 'drivekey_hinkal_transaction.py', 'drivekey_cctp_transaction.py',
        'usb-image-desktop.py', 'drivekey-candidate-policy.py', 'drivekey-candidate-broker.py', 'drivekey_rtc.py',
        'usb-profile.json', 'CANDIDATE-NOTICE.txt', 'LICENSES/DriveKey.txt']
} | {'etc/drivekey-candidate', 'etc/drivekey-usb-profile', 'etc/sysctl.d/99-drivekey-candidate.conf',
     'etc/security/limits.d/99-drivekey-candidate.conf'}
PROOF_FILES = ['commitment-verification-key.json', 'commitmentCalculator1x2-4.wasm', 'commitmentCalculator1x2_final-4.zkey', 'commitmentCalculator2x2-4.wasm', 'commitmentCalculator2x2_final-4.zkey', 'main-verification-key.json', 'mainEVMCircuit1x2x1-4.wasm', 'mainEVMCircuit1x2x1_final-4.zkey', 'mainEVMCircuit1x2x2-4.wasm', 'mainEVMCircuit1x2x2_final-4.zkey', 'mainEVMCircuit2x2x1-4.wasm', 'mainEVMCircuit2x2x1_final-4.zkey', 'payment-commitment-verification-key.json', 'payment-main-verification-key.json', 'withdrawal-main-verification-key.json', 'NOTICE.txt', 'SNARKJS-COPYING.txt', 'source.zip']
PAYLOAD_PATHS |= {'opt/drivekey/hinkal-prover/' + name for name in PROOF_FILES}
WORKER_ENTRIES = {'opt/drivekey/drivekey-gui-worker.cjs': 'scripts/usb-gui-worker.ts',
                  'opt/drivekey/drivekey-customer-enrollment-key-worker.cjs': 'offline-signer/customer-enrollment-key-worker.ts',
                  'opt/drivekey/drivekey-customer-enrollment-public-parser.cjs': 'offline-signer/customer-enrollment-public-parser.ts',
                  'opt/drivekey/drivekey-hinkal-owned-self-public-parser.cjs': 'offline-signer/hinkal-owned-self-public-parser.ts',
                  'opt/drivekey/drivekey-hinkal-proof-worker.cjs': 'offline-signer/hinkal-proof-worker.ts',
                  'opt/drivekey/drivekey-hinkal-proof-preparation-key-worker.cjs': 'offline-signer/hinkal-proof-preparation-key-worker.ts',
                  'opt/drivekey/drivekey-lifecycle-key-worker.cjs': 'offline-signer/usb-vault-key-worker.ts',
                  'opt/drivekey/drivekey-lifecycle-public-parser.cjs': 'offline-signer/usb-vault-public-parser.ts'}
for kind in ['enrollment', 'viewing', 'recipient', 'payment', 'swap', 'withdrawal', 'usdc-deposit', 'eth-deposit']:
    for role in ['public-parser', 'key-worker']:
        WORKER_ENTRIES['opt/drivekey/drivekey-hinkal-' + kind + '-' + role + '.cjs'] = 'offline-signer/hinkal-' + kind + '-' + role + '.ts'
for role in ['public-parser','key-worker']:
    WORKER_ENTRIES['opt/drivekey/drivekey-cctp-direct-'+role+'.cjs']='offline-signer/cctp-direct-'+role+'.ts'
for kind in ['eth-native', 'eth-trade', 'weth-conversion', 'lifi', 'robinhood-transfer']:
    for role, entry in [('public-parser', 'public-parser-worker'), ('key-worker', 'key-worker')]:
        WORKER_ENTRIES['opt/drivekey/drivekey-' + kind + '-' + role + '.cjs'] = 'offline-signer/' + kind + '-' + entry + '.ts'
COPIED_SOURCES = {'opt/drivekey/' + name: 'packaging/' + name for name in ['drivekey_customer_enrollment.py', 'drivekey_setup.py', 'drivekey_design_tokens.py', 'drivekey_usb_desktop.py',
    'drivekey_usb_transaction.py', 'drivekey_robinhood_transaction.py', 'drivekey_hinkal_enrollment.py', 'drivekey_hinkal_viewing.py', 'drivekey_hinkal_recipient.py', 'drivekey_hinkal_transaction.py', 'drivekey_cctp_transaction.py', 'drivekey_rtc.py', 'usb-profile.json']}
COPIED_SOURCES.update({'opt/drivekey/usb-image-desktop.py': 'scripts/usb-image-desktop.py',
    'opt/drivekey/drivekey-candidate-policy.py': 'scripts/candidate-launch-policy.py',
    'opt/drivekey/drivekey-candidate-broker.py': 'scripts/candidate-broker-launch.py', 'opt/drivekey/LICENSES/DriveKey.txt': 'LICENSE'})
COPIED_SOURCES.update({'opt/drivekey/hinkal-prover/' + name: 'public/hinkal-prover/' + name for name in PROOF_FILES})
# Liquid-glass presentation: one plain-Tk module and its bundled PNG art (display only).
GLASS_ART = sorted(path.name for path in (Path(__file__).resolve().parents[1] / 'packaging/glass').iterdir())
if not GLASS_ART or any(not re.fullmatch(r'[a-z0-9@-]+\.(?:png|json)', name) for name in GLASS_ART): raise ValueError('Unexpected glass art inventory')
COPIED_SOURCES.update({'opt/drivekey/drivekey_glass.py': 'packaging/drivekey_glass.py'})
COPIED_SOURCES.update({'opt/drivekey/glass/' + name: 'packaging/glass/' + name for name in GLASS_ART})
PAYLOAD_PATHS |= {'opt/drivekey/drivekey_glass.py'} | {'opt/drivekey/glass/' + name for name in GLASS_ART}
REQUIRED_SOURCES = set(WORKER_ENTRIES.values()) | set(COPIED_SOURCES.values()) | {
    'scripts/build-usb-candidate.mjs', 'scripts/stage-usb-candidate-linux.py', 'scripts/build-usb-image.py',
    'scripts/hinkal-local-prover-inventory.mjs',
    'scripts/build-usb-distribution.py', 'scripts/build-usb-single-image.py', 'scripts/security-interactive-image-init.py',
    'scripts/security-interactive-storage.py', 'scripts/build-security-interactive-image.py', 'scripts/test-usb-image-boot.py',
    'packaging/hinkal-standard-boot.json', 'packaging/usb-runtime-pins.json', 'package.json', 'pnpm-lock.yaml',
    'scripts/run-usb-vault-recovery.py','scripts/usb-vm-vault-exercise.py','scripts/hinkal-vm-vault-exercise.py','scripts/test-hinkal-image-boot.py'}


def bounded_regular(path, maximum):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_size > maximum:
        raise ValueError('Invalid bounded regular build input')
    return path


def strict_record(path, maximum=16 * 1024 * 1024):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result: raise ValueError('Duplicate build-record key')
            result[key] = value
        return result
    result = json.loads(bounded_regular(path, maximum).read_text(), object_pairs_hook=unique)
    if not isinstance(result, dict): raise ValueError('Build record must be an object')
    return result


def assert_sources(project, sources):
    if not isinstance(sources, dict) or not 1 <= len(sources) <= 20000:
        raise ValueError('Invalid source inventory')
    if not REQUIRED_SOURCES.issubset(sources): raise ValueError('Missing fixed combined USB entry/build/policy sources')
    for name, expected in sources.items():
        if not isinstance(expected, str) or not re.fullmatch(r'[0-9a-f]{64}', expected): raise ValueError('Invalid source digest')
        if sha(bounded_regular(relative_path(project, name), 64 * 1024 * 1024)) != expected:
            raise ValueError('Source changed: ' + name)


def assert_dependencies(source, dependencies):
    if not isinstance(dependencies, dict) or not 1 <= len(dependencies) <= 10000:
        raise ValueError('Invalid frozen dependency inventory')
    for name, expected in dependencies.items():
        if not isinstance(expected, str) or not re.fullmatch(r'[0-9a-f]{64}', expected): raise ValueError('Invalid dependency digest')
        path = bounded_regular(relative_path(Path(source) / 'dependency-sources', name), 64 * 1024 * 1024)
        if sha(path) != expected: raise ValueError('Frozen dependency source differs')


def relative_path(root, name):
    if not isinstance(name, str) or not name or '\\' in name or name.startswith('/') or any(p in ('', '.', '..') for p in name.split('/')):
        raise ValueError('Invalid relative build path')
    root = Path(root).resolve(strict=True)
    path = root / name
    for ancestor in [path, *path.parents]:
        if ancestor == root: break
        if ancestor.is_symlink(): raise ValueError('Symlink in build path')
    if not path.resolve(strict=False).is_relative_to(root): raise ValueError('Build path escapes root')
    return path


def protected_directory(path):
    info = Path(path).lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_gid != 0 or stat.S_IMODE(info.st_mode) != 0o755:
        raise ValueError('Untrusted root-owned build directory')


def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as handle:
        for data in iter(lambda: handle.read(1048576), b''): h.update(data)
    return h.hexdigest()


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


def main():
    if sys.platform != 'linux' or os.getuid() != 0 or len(sys.argv) != 2:
        raise ValueError('Linux root and a new combined USB input directory required')
    project = Path(__file__).resolve().parents[1]
    source = Path(sys.argv[1]).resolve(strict=True)
    plan = strict_record(source / 'candidate-inputs.json')
    if plan.get('kind') != 'drivekey-candidate-inputs' or plan.get('schemaVersion') != 1 or any(plan.get(k) is not False for k in ['signed', 'bootValidated', 'fundingReady', 'productionReady']):
        raise ValueError('Invalid combined candidate inputs')
    identifier = plan['candidateId']
    if not re.fullmatch(r'usb-20[0-9]{6}-r[1-9][0-9]*', identifier) or source.name != identifier:
        raise ValueError('Invalid new USB identity')
    profile = json.loads((project / 'packaging/usb-profile.json').read_text())
    if plan.get('profile') != profile['profile'] or plan.get('allowedScopes') != profile['allowedScopes']:
        raise ValueError('USB profile differs')
    if not isinstance(plan.get('artifacts'), dict) or set(plan['artifacts']) != PAYLOAD_PATHS:
        raise ValueError('Payload differs from fixed combined USB inventory')
    assert_sources(project, plan['sources'])
    assert_dependencies(source, plan.get('dependencySources'))
    for name, entry in WORKER_ENTRIES.items():
        if plan['artifacts'][name].get('entry') != entry: raise ValueError('Wrong fixed worker entry')
    for name, entry in COPIED_SOURCES.items():
        item = plan['artifacts'][name]
        if item.get('source') != entry or item.get('sha256') != plan['sources'][entry]:
            raise ValueError('Wrong frozen payload source')
    input_digest = sha(source / 'candidate-inputs.json')
    if sha(source / 'candidate-smoke.cjs') != plan['smokeSha256']: raise ValueError('Smoke bundle changed')
    policy = load_module('usb_stage_policy', project / 'scripts/candidate-launch-policy.py')
    if sha(BASE / 'opt/drivekey/candidate-contents.json') != BASE_MANIFEST_SHA256:
        raise ValueError('Historical runtime manifest differs')
    original = policy.validate_contents(BASE)
    if sha(BASE / 'opt/drivekey/node/bin/node') != plan['pinnedNode']['sha256']:
        raise ValueError('Historical Node differs from pinned input')
    required = sum(e.get('size', 0) for e in original['entries']) + sum(bounded_regular(relative_path(source / 'input-rootfs', name), 64 * 1024 * 1024).stat().st_size for name in plan['artifacts']) + 128 * 1024 * 1024
    if shutil.disk_usage('/dev/shm').free < required: raise ValueError('Insufficient RAM-backed staging capacity')
    STAGES.mkdir(mode=0o755, exist_ok=True); protected_directory(STAGES)
    stage = STAGES / identifier; stage.mkdir(mode=0o755)
    root = stage / 'rootfs'; shutil.copytree(BASE, root, symlinks=True)
    # Only this new, validated copy is pruned. No recursive removal is needed.
    removed = []
    for path in (root / 'opt/drivekey').iterdir():
        if path.is_file() and (path.suffix in ('.cjs', '.py') or path.name in ('candidate-contents.json', 'hinkal-image-runtime.json')):
            removed.append(str(path.relative_to(root))); path.unlink()
    (root / 'etc/drivekey-hinkal-only').unlink()
    origins = {e['path']: e.get('origin', {}) for e in original['entries']}
    for name, item in plan['artifacts'].items():
        src = bounded_regular(relative_path(source / 'input-rootfs', name), 64 * 1024 * 1024)
        if sha(src) != item['sha256']: raise ValueError('Payload changed: ' + name)
        target = relative_path(root, name)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.is_symlink(): raise ValueError('Unexpected payload symlink')
        shutil.copyfile(src, target); target.chmod(0o644)
        if sha(target) != item['sha256']: raise ValueError('Copied payload changed')
        origins[name] = item
    for name in ['security-interactive-image-init.py', 'security-interactive-storage.py']:
        target = root / 'opt/drivekey' / name
        shutil.copyfile(project / 'scripts' / name, target); target.chmod(0o644)
        if sha(target) != plan['sources']['scripts/' + name]: raise ValueError('Staged boot source changed')
        origins[str(target.relative_to(root))] = {'source': 'scripts/' + name, 'sha256': sha(target)}
    manifest = {**original, 'candidateId': identifier, 'profile': profile['profile'],
                'allowedScopes': profile['allowedScopes'], 'requiredButUnqualified': profile['requiredButUnqualified'],
                'sourceSha256': plan['sources'], 'entries': [],
                'dependencySourceSha256': plan['dependencySources'],
                'runtimeReuse': {'manifestSha256': BASE_MANIFEST_SHA256, 'removedExecutables': removed,
                                'limit': 'Local hash consistency only; root and initramfs remain unsigned'}}
    for path in sorted(root.rglob('*')):
        name = str(path.relative_to(root)); info = path.lstat()
        if stat.S_ISDIR(info.st_mode): path.chmod(0o755); os.chown(path, 0, 0); continue
        if name == 'opt/drivekey/candidate-contents.json': continue
        os.lchown(path, 0, 0)
        entry = {'path': name, 'mode': stat.S_IMODE(info.st_mode), 'uid': 0, 'gid': 0,
                 'origin': origins.get(name, {'role': 'verified historical display runtime'})}
        if stat.S_ISLNK(info.st_mode): entry.update(type='symlink', target=os.readlink(path))
        elif stat.S_ISREG(info.st_mode): entry.update(type='file', size=info.st_size, sha256=sha(path))
        else: raise ValueError('Special staged file')
        manifest['entries'].append(entry)
    mf = root / 'opt/drivekey/candidate-contents.json'
    mf.write_text(json.dumps(manifest, indent=2) + '\n'); mf.chmod(0o644)
    policy.validate_contents(root)
    assert_sources(project, plan['sources'])
    assert_dependencies(source, plan['dependencySources'])
    if sha(source / 'candidate-inputs.json') != input_digest: raise ValueError('Candidate inputs changed during staging')
    result = {'candidateId': identifier, 'rootfs': str(root), 'manifestSha256': sha(mf),
              'candidateInputsSha256': input_digest, 'candidateSourceHashes': plan['sources'],
              'candidateDependencyHashes': plan['dependencySources'],
              'files': len(manifest['entries']), 'bytes': sum(e.get('size', 0) for e in manifest['entries']),
              'historicalRuntimeManifestSha256': BASE_MANIFEST_SHA256, 'fundingReady': False, 'imageBuilt': False}
    (source / 'stage-result.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result))


if __name__ == '__main__': main()
