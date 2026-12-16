# Checking the R101 trial image (release v2026.12.09-robinhood-trial-beta)

This folder ties the trial download to the source in this branch. Everything below can be repeated by a reviewer.

## The chain of hashes

| Step | What | SHA-256 |
|---|---|---|
| 1 | `DriveKey-Robinhood-trial-20261209.zip` (the release download) | `314382886bb2833081196c59dc4fcd25b7b612a99189ab1a869865fb51186f19` |
| 2 | `tester-pack/stick/drivekey-r101-trial.img.xz` inside the zip | `d908b3a6491252e3f16e2e0c221d8760ae25db944c7d2a193f605152bc58b882` |
| 3 | the image after `xz -d` (1 GiB) | `66cdcb35d8e0feaf1e5d0c2ddeca8e74fa14176eddacd945025b2582c7f7c660` |
| 4 | `live/rootfs.squashfs` in the image | `479fbb1194fb9187fe6b473cd31f8f7101a1e269a4665b5cc7eaea179d687bd0` |
| 4 | `live/vmlinuz` | `2b2358b37674d2505350528875bb17afae2a36522a9e8a9417eaca65a7da0e08` |
| 4 | `live/initramfs.cpio.gz` | `408f77c3e7aadf5c229eb7a1bcd56096efc8b4c39659f82e08ccbac704e6d966` |

Records in this folder:

- `image-contents.json`: every file in the root filesystem (2,097 entries) with its SHA-256, and the SHA-256 of each of the 524 source files and 589 dependency files the signer programs were built from.
- `image-build.json`, `distribution-build.json`, `single-usb-build.json`: the build records (inputs, tools, partition layout).
- `compressed-image.json`, `pack-image.json`, `pack-SHA256.txt`: the hashes of the packed image.

Local folder paths in `compressed-image.json` and in `trial/scripts` were shortened to `/work`. No other file was changed.

## How to repeat the checks (Linux, root for the mounts)

```
sha256sum DriveKey-Robinhood-trial-20261209.zip
xz -dc tester-pack/stick/drivekey-r101-trial.img.xz > r101.img && sha256sum r101.img
mount -o ro,loop -t iso9660 r101.img /mnt/iso
sha256sum /mnt/iso/live/rootfs.squashfs /mnt/iso/live/vmlinuz /mnt/iso/live/initramfs.cpio.gz
mount -o ro,loop -t squashfs /mnt/iso/live/rootfs.squashfs /mnt/root
```

Then hash every file under `/mnt/root` and compare with `entries` in `image-contents.json`, and hash every source file in this branch and compare with `sourceSha256` in the same file.

To rebuild the signer programs (the `.cjs` files in `/opt/drivekey`) from this source:

```
pnpm install --frozen-lockfile
node scripts/build-usb-candidate.mjs usb-YYYYMMDD-r1
```

and compare `artifacts` in the new `outputs/usb-candidates/<id>/candidate-inputs.json` with the hashes in `image-contents.json`.

## What we checked ourselves (15 Dec 2026, one PC, WSL)

- Steps 1 to 4: all hashes match the records.
- All 2,097 recorded files are in the shipped image with the recorded hash. One file is in the image and not in the list: `opt/drivekey/candidate-contents.json`.
- All 524 source files in this branch match the hashes recorded at build time.
- Rebuilt the signer programs from this source: all 36, including the two Robinhood transfer programs, are byte for byte the ones in the shipped image. The only build output that differs is `etc/drivekey-candidate`, which holds the build's ID.

## Network

- The image carries 46 kernel modules, all in the initramfs: disk, USB, keyboard and mouse, display, file systems. No network, Wi-Fi or Bluetooth driver. The root filesystem holds no kernel modules.
- No standalone network programs in the root filesystem: no `dhclient`, `dhcpcd`, `wpa_supplicant`, NetworkManager, `ssh`, `sshd`, `curl`, `socat`, `systemd-networkd`, `iw`, `rfkill`, `bluetoothd`.
- **BusyBox is present and it does contain network tools.** `usr/bin/busybox` (the stock Debian build, SHA-256 `eb7c19bbe1311b43608fc0ae032abc87bd3122fe895a5dec54261d0d1feff19f`, in both the initramfs and the root filesystem) includes these applets: `arp arping brctl ftpget ftpput hostname httpd ifconfig ifdown ifup ip nbd-client nc netstat nslookup ping ping6 route ssl_client telnet tftp traceroute udhcpc udhcpc6 udhcpd wget`. They have no network device to use in this image, but they are there. Corrected 15 Dec 2026: the first version of this file listed `ip`, `wget`, `nc`, `telnet` and `ping` as absent, which was true of file names only.
- The kernel is the stock Debian one (6.12.107+deb13-amd64). Its network stack is built in; the network drivers are modules, and none of them is in the image.
- The trial starts the VM with no network card (`-nodefaults -nic none`, see `trial/kit/trial-server.ts`).

## Limits, read these

- **The whole image is not rebuilt to the same hash.** Each build puts a time-based ID into the image (boot label, file names), so a new build gives a different image hash. What is repeatable today is the signer programs and the per-file hashes above.
- **The rebuild was done on the PC that made the release**, with the same dependency folder. The bundler writes the dependency path into its output, so a rebuild in another path may differ in those path strings until that is normalised. A rebuild on a second machine has not been done.
- **The base system is not built from source here.** The Debian-based runtime, kernel and boot files come from an earlier build and are pinned by hash in the records; their build inputs are not in this branch.
- **The network statement is about what is in the image.** The Python standard library is present (it includes network modules), BusyBox carries network applets (see above), and whether the stock kernel has any network driver built in rather than as a module was not examined. No traffic capture on real hardware has been done.
- **Planned, not done:** a BusyBox built without network applets, and a kernel built without physical network, Wi-Fi and Bluetooth drivers (loopback and Unix sockets kept).
- **Five large proving-key files** (`public/hinkal-prover/*.zkey`, 151 MB, third-party) are left out of this branch. Their hashes are in `image-contents.json`; they are not used by the Robinhood transfers.
- Trial build, not for real funds. Not tested on a physical stick or the real chain. No outside audit.
