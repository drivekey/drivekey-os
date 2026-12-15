"""R101 trial candidate: the same four builders and compression as operator-lifecycle-r100/build-final-os-r100-source.py,
run from the work-folder copy of the source, published inside the work folder. Writes no pointer file anywhere.
Usage (WSL, root): python3 -B build-os-r101.py <candidateId>"""
from pathlib import Path
import hashlib
import json
import lzma
import re
import shutil
import subprocess
import sys
import time

work=Path('/work/robinhood-trial-20261207')
source=work/'source'
if len(sys.argv) != 2 or not re.fullmatch(r'usb-[0-9]{8}-r[0-9]+', sys.argv[1]):
    raise RuntimeError('Pass one existing frozen USB candidate ID')
candidate=source/'outputs/usb-candidates'/sys.argv[1]
if not candidate.is_dir():
    raise RuntimeError('Frozen candidate directory is missing')
image_id='interactive-20261207-r'+str(time.time_ns()//1_000_000)
output=Path('/dev/shm/drivekey-r101-trial-output')/image_id
published=work/'os'/image_id
published.mkdir(parents=True)
if shutil.disk_usage(work).free < 400*1024*1024:
    raise RuntimeError('Insufficient space for compressed image plus reserve')
steps=[('stage-usb-candidate-linux.py',[str(candidate)]),
       ('build-usb-image.py',[str(candidate),str(output)]),
       ('build-usb-distribution.py',[str(output),'/opt/drivekey-secureboot-1792943400027/root']),
       ('build-usb-single-image.py',[str(output)])]
for script,args in steps:
    with (published/(script+'.log')).open('wb') as log:
        subprocess.run(['python3','-B',str(source/'scripts'/script),*args],stdout=log,stderr=log,check=True)
    print(script+' passed',flush=True)
record=json.loads((output/'single-usb-build.json').read_text())
compressed=published/'drivekey-redesign-r1-compact-1GiB.img.xz'
digest=hashlib.sha256();total=0
with (output/record['imageName']).open('rb') as src,lzma.open(compressed,'xb',preset=6) as dst:
    while chunk:=src.read(1024*1024):
        digest.update(chunk);total+=len(chunk);dst.write(chunk)
if digest.hexdigest()!=record['sha256'] or total!=record['bytes']:
    raise RuntimeError('Expanded source changed during compression')
verified=hashlib.sha256();expanded=0
with lzma.open(compressed,'rb') as src:
    while chunk:=src.read(1024*1024):
        verified.update(chunk);expanded+=len(chunk)
        if expanded>record['bytes']:raise RuntimeError('Expanded image exceeds bound')
if verified.hexdigest()!=record['sha256'] or expanded!=record['bytes']:
    raise RuntimeError('Compressed image readback differs')
for name in ['image-build.json','image-contents.json','distribution-build.json','single-usb-build.json','single-usb-partition-verification.log']:
    shutil.copyfile(output/name,published/name)
compressed_hash=hashlib.file_digest(compressed.open('rb'),'sha256').hexdigest()
result={'kind':'drivekey-r101-trial-compressed-usb-image','imageId':image_id,'filename':compressed.name,
        'bytes':compressed.stat().st_size,'sha256':compressed_hash,'expandedBytes':expanded,
        'expandedSHA256':verified.hexdigest(),'compressedReadbackVerified':True,
        'candidateInputs':str(candidate),'published':str(published),
        'rawImageDistributed':False,'bootValidated':False,'fundingReady':False,'productionReady':False}
(published/'compressed-image.json').write_text(json.dumps(result,indent=2)+'\n')
(work/'os-image-path-r101-trial.txt').write_text(str(published)+'\n')
print(json.dumps(result),flush=True)
