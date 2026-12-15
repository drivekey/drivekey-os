#!/bin/bash
# R101 trial image build (WSL, root). Usage: build-os-r101.sh <candidateId>
set -u
W='/work/robinhood-trial-20261207'
df -h /dev/shm | tail -n 1
python3 -B "$W/scripts/build-os-r101.py" "$1" > "$W/logs/image-build-r101.log" 2>&1
echo "build exit $?"
tail -n 3 "$W/logs/image-build-r101.log"
