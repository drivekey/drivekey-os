#!/bin/bash
# R101 trial VM runs (WSL, root). Usage: run-vm-r101.sh <exercise> [seedDir]
#   boot-uefi | boot-secure | fork-wallet-setup | robinhood-transfer-sign <vm-seed-dir> | robinhood-transfer-refuse <vm-seed-dir>
# The throw-away wallet secret is kept in WSL's own disk (/root), never on the Windows disk; remove-secret deletes it.
set -u
W='/work'; T="$W/robinhood-trial-20261207"
SRC="$T/source"; RUN="$T/scripts/run-os-vm-in-ram-r101.py"; OUT="$T/vm"; LOG="$T/logs/vm-runs-r101.log"; S=/root/.r101-trial-secret
ex="${1:-}"
# Optional: 3rd argument = what a refused request must show (heading of the reason, or expired-review); 4th = display size.
r="${3:-}"; s="${4:-}"; [ "$r" = - ] && r=""; [ "$s" = - ] && s=""
export DRIVEKEY_RH_REFUSAL="$r"; export DRIVEKEY_VM_SCREENS="$s"
if [ "$ex" = remove-secret ]; then rm -f "$S"; echo "secret removed"; exit 0; fi
# The nightly fork run owns the VM from 02:00 to 05:30 Warsaw: nothing starts from 01:30 to 05:30.
now=$(TZ=Europe/Warsaw date +%H%M)
if [ "$now" -ge 0130 ] && [ "$now" -lt 0530 ]; then echo "refused: nightly window ($now Warsaw)"; exit 3; fi
if pgrep -f qemu-system-x86_64 >/dev/null; then echo "refused: another VM is running"; exit 3; fi
IMG="$(cat "$T/os-image-path-r101-trial.txt")"
[ -d "$IMG" ] || { echo "image folder missing"; exit 2; }
mkdir -p "$OUT"
if [ ! -f "$S" ]; then (umask 077; python3 -c "import secrets,sys; sys.stdout.write(secrets.token_hex(24))" > "$S"); fi
case "$ex" in
  boot-uefi|boot-secure) line=$(nice -n 15 python3 -B "$RUN" "$SRC" "$IMG" "$OUT" "$ex" 2>>"$LOG.err" | tail -n 1) ;;
  fork-wallet-setup) line=$(head -c 48 "$S" | nice -n 15 python3 -B "$RUN" "$SRC" "$IMG" "$OUT" "$ex" 2>>"$LOG.err" | tail -n 1) ;;
  robinhood-transfer-sign|robinhood-transfer-refuse) line=$(head -c 24 "$S" | nice -n 15 python3 -B "$RUN" "$SRC" "$IMG" "$OUT" "$ex" "$2" 2>>"$LOG.err" | tail -n 1) ;;
  *) echo "unsupported exercise"; exit 2 ;;
esac
echo "$(TZ=Europe/Warsaw date '+%Y-%m-%d %H:%M:%S') $ex $line" >> "$LOG"
echo "$line"