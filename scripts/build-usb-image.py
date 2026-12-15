#!/usr/bin/python3
"""Build a new combined candidate squashfs/kernel/initramfs from an exact stage."""
import json
import lzma
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
sys.dont_write_bytecode = True
from importlib.util import spec_from_file_location, module_from_spec


def module(name, path):
    spec = spec_from_file_location(name, path); value = module_from_spec(spec)
    spec.loader.exec_module(value); return value


def run(args, **kw): return subprocess.run(args, check=True, **kw)


def main():
    if sys.platform != 'linux' or os.getuid() != 0 or len(sys.argv) != 3:
        raise ValueError('Linux root, staged USB inputs and NEW output required')
    project = Path(__file__).resolve().parents[1]
    stage_tool = module('usb_stage', project / 'scripts/stage-usb-candidate-linux.py')
    sha = stage_tool.sha
    source = Path(sys.argv[1]).resolve(strict=True); output = Path(sys.argv[2]).resolve()
    plan = stage_tool.strict_record(source / 'candidate-inputs.json')
    input_digest = sha(source / 'candidate-inputs.json')
    if not re.fullmatch(r'interactive-20[0-9]{6}-r[1-9][0-9]{9,19}', output.name): raise ValueError('Invalid image identity')
    if plan.get('profile') != 'ethereum-solana-hinkal-usb-v1': raise ValueError('Wrong candidate profile')
    stage_tool.assert_sources(project, plan['sources'])
    stage_tool.assert_dependencies(source, plan.get('dependencySources'))
    pins = stage_tool.strict_record(project / 'packaging/usb-runtime-pins.json')
    if pins.get('kind') != 'drivekey-usb-historical-runtime-pins' or pins.get('baselineContentsSha256') != stage_tool.BASE_MANIFEST_SHA256:
        raise ValueError('Wrong historical runtime pin profile')
    stage = stage_tool.strict_record(source / 'stage-result.json')
    stage_digest = sha(source / 'stage-result.json')
    if stage.get('candidateInputsSha256') != input_digest or stage.get('candidateSourceHashes') != plan['sources']:
        raise ValueError('Stage belongs to different candidate inputs')
    if stage.get('candidateDependencyHashes') != plan['dependencySources']: raise ValueError('Stage dependency identity differs')
    root = Path(stage['rootfs']).resolve(strict=True)
    stage_tool.protected_directory(stage_tool.STAGES)
    if root != stage_tool.STAGES / plan['candidateId'] / 'rootfs': raise ValueError('Unexpected RAM stage')
    mf = root / 'opt/drivekey/candidate-contents.json'
    if sha(mf) != stage['manifestSha256']: raise ValueError('Stage manifest changed')
    if sha(root / 'opt/drivekey/drivekey-candidate-policy.py') != plan['sources']['scripts/candidate-launch-policy.py']:
        raise ValueError('Staged policy differs from frozen trusted project source')
    # Never execute a Python file selected by an unsigned stage manifest on the
    # build host. Validate data with the already frozen project implementation.
    policy = module('usb_policy', project / 'scripts/candidate-launch-policy.py')
    manifest = policy.validate_contents(root)
    if manifest.get('profile') != plan['profile'] or manifest.get('allowedScopes') != plan['allowedScopes']:
        raise ValueError('Stage scopes differ')
    if manifest.get('sourceSha256') != plan['sources'] or manifest.get('dependencySourceSha256') != plan['dependencySources'] or set(plan.get('artifacts', {})) != stage_tool.PAYLOAD_PATHS:
        raise ValueError('Stage source or payload inventory differs')
    entries = {entry['path']: entry for entry in manifest['entries']}
    for name, item in plan['artifacts'].items():
        if entries.get(name, {}).get('sha256') != item['sha256'] or sha(stage_tool.relative_path(root, name)) != item['sha256']:
            raise ValueError('Stage artifact differs from candidate inputs: ' + name)
    # All large intermediate boot files remain in RAM, not the WSL backing disk.
    work_parent = Path('/dev/shm/drivekey-usb-images')
    work_parent.mkdir(mode=0o755, exist_ok=True); stage_tool.protected_directory(work_parent)
    work = work_parent / output.name
    work.mkdir(mode=0o755, exist_ok=False); output.mkdir(parents=True, exist_ok=False)
    boot = module('usb_boot', project / 'scripts/build-security-interactive-image.py')
    label = 'DKI_' + output.name.rsplit('r', 1)[1]
    for name in ['drivekey-unfunded-image', 'drivekey-interactive-image']:
        (root / 'etc' / name).write_text(output.name + '\n')
    # Re-inventory changed identity markers; no policy byte can change unnoticed.
    for e in manifest['entries']:
        if e['path'] in ['etc/drivekey-unfunded-image', 'etc/drivekey-interactive-image']:
            e.update(size=(root / e['path']).stat().st_size, sha256=sha(root / e['path']))
    manifest['imageId'] = output.name
    mf.write_text(json.dumps(manifest, indent=2) + '\n'); policy.validate_contents(root)
    init = work / 'initramfs'; init.mkdir()
    def copy(src, name):
        target = init / name; target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, target); target.chmod(0o755)
    for name in ['usr/bin/busybox', 'usr/lib/x86_64-linux-gnu/libresolv.so.2', 'usr/lib/x86_64-linux-gnu/libc.so.6', 'usr/lib64/ld-linux-x86-64.so.2']:
        copy(root / name, name)
    boot_elf = {'usr/sbin/losetup': Path('/usr/sbin/losetup')}
    for name in re.findall(r'(?:=>\s*)?(/[^\s()]+)', run(['/usr/bin/ldd', '/usr/sbin/losetup'], capture_output=True, text=True).stdout):
        relative = name.lstrip('/'); relative = 'usr/' + relative if relative.startswith(('lib/', 'lib64/')) else relative
        boot_elf[relative] = Path(name).resolve(strict=True)
    if {name: sha(path) for name, path in boot_elf.items()} != pins['bootElfHashes']:
        raise ValueError('Boot ELF closure differs from frozen historical runtime')
    for name, path in boot_elf.items(): copy(path, name)
    for name, target in [('lib', 'usr/lib'), ('lib64', 'usr/lib64'), ('bin', 'usr/bin')]: (init / name).symlink_to(target)
    for name in ['sh', 'mount', 'mkdir', 'sleep', 'switch_root', 'insmod', 'echo', 'cat', 'grep', 'blkid', 'wc', 'poweroff', 'readlink', 'awk']:
        (init / 'usr/bin' / name).symlink_to('busybox')
    modules, hashes = [], {}
    for name in boot.MODULES:
        data = run(['/usr/sbin/modprobe', '--show-depends', '-d', str(boot.BASE), '-S', boot.KERNEL, name], capture_output=True, text=True).stdout
        for line in data.splitlines():
            if not line.startswith('insmod '): continue
            path = Path(line.split()[1]); name = 'modules/' + path.name.removesuffix('.xz')
            if name in modules: continue
            if '/drivers/net/' in str(path) or '/kernel/net/' in str(path): raise ValueError('Network module in closure')
            target = init / name; target.parent.mkdir(exist_ok=True)
            target.write_bytes(lzma.decompress(path.read_bytes()) if path.suffix == '.xz' else path.read_bytes())
            modules.append(name); hashes[name] = sha(target)
    if hashes != pins['kernelModules']: raise ValueError('Kernel module closure differs from frozen historical runtime')
    (init / 'init').write_text(boot.init_script(modules, label, output.name)); (init / 'init').chmod(0o755)
    (output / 'initramfs.cpio.gz').write_bytes(boot.archive_init(init))
    shutil.copyfile(boot.BASE.parent / 'live' / ('vmlinuz-' + boot.KERNEL), output / 'vmlinuz')
    if sha(output / 'vmlinuz') != pins['kernelSha256']: raise ValueError('Kernel differs from frozen historical runtime')
    run(['/usr/bin/mksquashfs', str(root), str(output / 'rootfs.squashfs'), '-noappend', '-comp', 'xz', '-no-progress', '-processors', '2'], stdout=subprocess.DEVNULL)
    shutil.copyfile(mf, output / 'image-contents.json')
    stage_tool.assert_sources(project, plan['sources'])
    if sha(source / 'candidate-inputs.json') != input_digest or sha(source / 'stage-result.json') != stage_digest:
        raise ValueError('Candidate predecessor record changed during image build')
    sources = {name: sha(project / name) for name in ['scripts/build-usb-image.py', 'scripts/stage-usb-candidate-linux.py',
        'scripts/build-security-interactive-image.py', 'scripts/security-interactive-image-init.py', 'scripts/security-interactive-storage.py']}
    result = {'kind': 'drivekey-usb-unfunded-image', 'imageId': output.name, 'candidateId': plan['candidateId'],
              'profile': plan['profile'], 'work': str(work), 'bootLabel': label, 'bootLayout': boot.BOOT_LAYOUT,
              'sources': sources, 'candidateSourceHashes': plan['sources'], 'kernelModules': hashes,
              'candidateDependencyHashes': plan['dependencySources'],
              'candidateInputsSha256': input_digest, 'stageResultSha256': stage_digest,
              'candidateContentsSha256': sha(mf),
              'runtimePinsSha256': plan['sources']['packaging/usb-runtime-pins.json'],
              'artifacts': {name: {'sha256': sha(output / name), 'bytes': (output / name).stat().st_size}
                            for name in ['vmlinuz', 'initramfs.cpio.gz', 'rootfs.squashfs', 'image-contents.json']},
              'signed': False, 'bootTest': False, 'fundingReady': False, 'productionReady': False,
              'initramfsAuthenticatedBySecureBoot': False}
    (output / 'image-build.json').write_text(json.dumps(result, indent=2) + '\n'); print(json.dumps(result))


if __name__ == '__main__': main()
