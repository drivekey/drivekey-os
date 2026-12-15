# DriveKey OS: source of the R101 trial build

This branch holds the exact source of the stick image in the release
[v2026.12.09-robinhood-trial-beta](https://github.com/drivekey/drivekey-os/releases/tag/v2026.12.09-robinhood-trial-beta)
(Robinhood Chain transfer trial).

Start with [docs/releases/r101-trial/VERIFY.md](docs/releases/r101-trial/VERIFY.md): the hash chain from the download
to every file in the image, how to repeat each check, and what is not proven yet.

- `core`, `offline-signer`, `packaging`, `public`, `scripts`: the 524 source files recorded by the build.
- `trial`: the trial page, its local server and the scripts that built and packed the image.
- `docs/releases/r101-trial`: the build records.

Files are stored byte for byte (`* -text`), so their hashes match the build record on any system.

Trial build, not for real funds. No outside audit.
