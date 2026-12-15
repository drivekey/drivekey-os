#!/usr/bin/python3
"""Package exact combined USB artifacts with standard signed UEFI and BIOS boot."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import importlib.util
sys.dont_write_bytecode = True

def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as handle:
        for block in iter(lambda: handle.read(1048576), b''): h.update(block)
    return h.hexdigest()

def main():
    if len(sys.argv) != 3: raise ValueError('combined USB image and extracted pinned Debian boot packages required')
    source = Path(sys.argv[1]).resolve(strict=True)
    boot_root = Path(sys.argv[2]).resolve(strict=True)
    project = Path(__file__).resolve().parent.parent
    spec = importlib.util.spec_from_file_location('usb_record_policy', project / 'scripts/stage-usb-candidate-linux.py')
    records = importlib.util.module_from_spec(spec); spec.loader.exec_module(records)
    build = records.strict_record(source / 'image-build.json')
    build_digest = sha(source / 'image-build.json'); builder_digest = sha(__file__)
    if build['kind'] != 'drivekey-usb-unfunded-image' or build['fundingReady'] is not False: raise ValueError('combined USB candidate image required')
    if not re.fullmatch(r'interactive-20[0-9]{6}-r[1-9][0-9]*', build['imageId']): raise ValueError('Wrong image identity')
    if build.get('profile') != 'ethereum-solana-hinkal-usb-v1' or build.get('imageId') != source.name or set(build.get('artifacts', {})) != {'vmlinuz', 'initramfs.cpio.gz', 'rootfs.squashfs', 'image-contents.json'}:
        raise ValueError('Exact combined artifact inventory required')
    if build.get('candidateContentsSha256') != sha(source / 'image-contents.json'):
        raise ValueError('Candidate contents binding differs')
    contents = records.strict_record(source / 'image-contents.json')
    if contents.get('sourceSha256') != build.get('candidateSourceHashes') or contents.get('dependencySourceSha256') != build.get('candidateDependencyHashes') or contents.get('imageId') != build['imageId'] or contents.get('candidateId') != build['candidateId']:
        raise ValueError('Candidate source or identity binding differs')
    records.assert_sources(project, build['candidateSourceHashes'])
    boot_policy_path = project / 'packaging/hinkal-standard-boot.json'
    boot_policy = json.loads(boot_policy_path.read_text())
    boot_files = {}
    for name in ('shim', 'grub'):
        file = boot_root / boot_policy[name]['path']
        if not file.is_file() or file.is_symlink() or sha(file) != boot_policy[name]['sha256']:
            raise ValueError('Standard boot binary differs: ' + name)
        signatures = subprocess.run(['/usr/bin/sbverify', '--list', str(file)], check=True, capture_output=True, text=True).stdout
        boot_files[name] = {**boot_policy[name], 'signatures': signatures}
    for name, expected in build['sources'].items():
        if sha(project / name) != expected: raise ValueError('Image source changed: ' + name)
    for name, expected in build['artifacts'].items():
        if sha(source / name) != expected['sha256'] or (source / name).stat().st_size != expected['bytes']: raise ValueError('Image artifact changed')
    work = Path(build['work']).resolve(strict=True)
    if work.parent != Path('/dev/shm/drivekey-usb-images') or work.name != source.name: raise ValueError('Wrong image work directory')
    records.protected_directory(work.parent); records.protected_directory(work)
    stage = work / 'iso-root'; stage.mkdir(); (stage / 'live').mkdir(); (stage / 'boot/grub/i386-pc').mkdir(parents=True)
    for name, expected in build['artifacts'].items():
        shutil.copyfile(source / name, stage / 'live' / name)
        if sha(stage / 'live' / name) != expected['sha256']: raise ValueError('Staged distribution payload changed')
    # A quiet start: no menu wait, and console text is drawn black on black (the consoles and the
    # serial log are unchanged). A start-up failure switches the text back to visible before it prints.
    hidden = ','.join(['0'] * 16)
    config = '''set timeout=0
set timeout_style=hidden
set default=0
terminal_input console
terminal_output console
menuentry "DriveKey Ethereum + Hinkal - unqualified candidate" {
 linux /live/vmlinuz console=tty0 console=ttyS0,115200 rdinit=/init ro panic=0 drivekey.interactive=1 vt.global_cursor_default=0 vt.default_red=%s vt.default_grn=%s vt.default_blu=%s
 initrd /live/initramfs.cpio.gz
}
''' % (hidden, hidden, hidden)
    (stage / 'boot/grub/grub.cfg').write_text(config)
    # Optical boot starts on the ISO filesystem. USB firmware starts GRUB on
    # the separate EFI FAT partition instead, which must explicitly locate it.
    menu_name = 'usb-' + build['imageId'] + '.cfg'
    (stage / 'boot/grub' / menu_name).write_text(config)
    efi_bootstrap = work / 'efi-bootstrap.cfg'
    efi_bootstrap.write_text('search --no-floppy --file --set=root /boot/grub/' + menu_name +
        '\nset prefix=($root)/boot/grub\nconfigfile ($root)/boot/grub/' + menu_name + '\n')
    # BIOS boot remains available. The signed UEFI path uses only the pinned
    # vendor binaries; no GRUB module or custom key is enrolled in firmware.
    bootstrap = work / 'bios-bootstrap.cfg'
    bootstrap.write_text('search --label ' + build['bootLabel'] + ' --set=root\nset prefix=($root)/boot/grub\nconfigfile /boot/grub/grub.cfg\n')
    core = work / 'bios-core.img'
    modules = 'biosdisk iso9660 part_gpt part_msdos normal linux configfile search search_label memdisk tar'
    subprocess.run(['/usr/bin/grub-mkstandalone', '-O', 'i386-pc', '-o', str(core), '--install-modules=' + modules,
                    '--modules=' + modules, '--locales=', '--fonts=', 'boot/grub/grub.cfg=' + str(bootstrap)], check=True)
    (stage / 'boot/grub/i386-pc/eltorito.img').write_bytes(Path('/usr/lib/grub/i386-pc/cdboot.img').read_bytes() + core.read_bytes())
    efi = work / 'signed-efi.img'
    with efi.open('xb') as file: file.truncate(16 * 1024 * 1024)
    subprocess.run(['/usr/sbin/mkfs.vfat', '-F', '16', str(efi)], check=True, capture_output=True)
    subprocess.run(['/usr/bin/mmd', '-i', str(efi), '::/EFI', '::/EFI/BOOT', '::/boot', '::/boot/grub'], check=True)
    for name, target in [('shim', 'BOOTX64.EFI'), ('grub', 'grubx64.efi')]:
        subprocess.run(['/usr/bin/mcopy', '-i', str(efi), str(boot_root / boot_policy[name]['path']), '::/EFI/BOOT/' + target], check=True)
    for target in ('::/boot/grub/grub.cfg', '::/EFI/BOOT/grub.cfg'):
        subprocess.run(['/usr/bin/mcopy', '-i', str(efi), str(efi_bootstrap), target], check=True)
    notices = stage / 'boot/vendor-notices'; notices.mkdir()
    for name in ('shim-signed', 'grub-efi-amd64-signed'):
        shutil.copyfile(boot_root / 'usr/share/doc' / name / 'copyright', notices / (name + '.txt'))
    iso = source / ('drivekey-usb-amd64-' + build['imageId'] + '-candidate.iso')
    if iso.exists(): raise ValueError('ISO already exists')
    command = ['/usr/bin/xorriso', '-as', 'mkisofs', '-r', '-J', '-V', build['bootLabel'], '-o', str(iso),
               '--grub2-mbr', '/usr/lib/grub/i386-pc/boot_hybrid.img', '--protective-msdos-label',
               '-partition_offset', '16', '-append_partition', '2', '0xef', str(efi), '-appended_part_as_gpt',
               '-c', '/boot.catalog', '-b', 'boot/grub/i386-pc/eltorito.img', '-no-emul-boot', '-boot-load-size', '4',
               '-boot-info-table', '--grub2-boot-info', '-eltorito-alt-boot',
               '-e', '--interval:appended_partition_2:all::', '-no-emul-boot', str(stage)]
    result = subprocess.run(command, capture_output=True, text=True)
    (source / 'distribution-build.log').write_text(result.stdout + result.stderr); result.check_returncode()
    if iso.stat().st_size > build['bootLayout']['protectedPrefixBytes']: raise ValueError('ISO exceeds protected boot extent')
    catalog = subprocess.run(['/usr/bin/xorriso', '-indev', 'stdio:' + str(iso), '-report_el_torito', 'plain', '-report_system_area', 'plain'], capture_output=True, text=True, check=True)
    (source / 'distribution-boot-catalog.txt').write_text(catalog.stdout + catalog.stderr)
    digest = sha(iso); (source / 'SHA256SUMS').write_text(digest + '  ' + iso.name + '\n')
    records.assert_sources(project, build['candidateSourceHashes'])
    if sha(source / 'image-build.json') != build_digest or sha(__file__) != builder_digest:
        raise ValueError('Distribution predecessor or builder changed')
    record = {'kind': 'drivekey-usb-unsigned-distribution', 'imageId': build['imageId'], 'isoName': iso.name, 'sha256': digest,
        'imageBuildSha256': build_digest, 'candidateInputsSha256': build['candidateInputsSha256'],
        'candidateContentsSha256': build['candidateContentsSha256'], 'candidateSourceHashes': build['candidateSourceHashes'],
        'candidateDependencyHashes': build['candidateDependencyHashes'],
        'bytes': iso.stat().st_size, 'bootLabel': build['bootLabel'], 'sources': build['sources'], 'artifacts': build['artifacts'],
        'distributionSourceSha256': builder_digest, 'grubMkstandaloneSha256': sha('/usr/bin/grub-mkstandalone'),
        'xorrisoSha256': sha('/usr/bin/xorriso'),
        'bootPolicySourceSha256': sha(boot_policy_path), 'standardSecureBoot': True, 'bootChain': boot_files,
        'customEnrollmentRequired': False, 'initramfsAuthenticatedBySecureBoot': False,
        'efiBootstrapSha256': sha(efi_bootstrap), 'efiBootstrapTargets': ['/boot/grub/grub.cfg', '/EFI/BOOT/grub.cfg'],
        'isoMenuPath': '/boot/grub/' + menu_name,
        'grubVersion': subprocess.check_output(['/usr/bin/grub-mkstandalone', '--version'], text=True).strip(),
        'xorrisoVersion': subprocess.check_output(['/usr/bin/xorriso', '-version'], text=True, stderr=subprocess.DEVNULL).strip(),
        'bootCatalogSha256': sha(source / 'distribution-boot-catalog.txt'), 'signed': False, 'bootTest': False, 'fundingReady': False}
    (source / 'distribution-build.json').write_text(json.dumps(record, indent=2) + '\n'); print(json.dumps(record))

if __name__ == '__main__': main()

