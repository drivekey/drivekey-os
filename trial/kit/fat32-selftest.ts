// Self-test of kit/fat32.ts against a real copy of the stick image. Usage: node fat32-selftest.cjs <image> <outDir>
// Writes, reads back, removes and rewrites files in /DriveKey; the caller then checks the same image with fsck.fat and mtools.
import {writeFileSync} from 'node:fs';
import {createHash, randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {Fat32} from './fat32';
const [image, out] = process.argv.slice(2), START = 268435456, LENGTH = 804257792, sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const expect: Record<string, string> = {}, check = (ok: boolean, what: string) => {if (!ok) throw Error('FAILED: ' + what); console.log('ok   ' + what);};
let fat = new Fat32(image, START, LENGTH, true);
const before = fat.list('DriveKey'); check(Array.isArray(before) && before!.some(e => e.name === 'wallet-multi-public.json'), 'lists the folder made by mtools: ' + JSON.stringify(before));
check(fat.list('NoSuchFolder') === null, 'missing folder is null');
const seeded = fat.readFile('DriveKey', 'wallet-multi-public.json')!; expect['wallet-multi-public.json'] = sha(seeded); check(seeded.length > 0, 'reads an mtools file, ' + seeded.length + ' bytes');
check(fat.readFile('DriveKey', 'WALLET-MULTI-PUBLIC.JSON')!.equals(seeded), 'name match ignores case');
check(fat.readFile('DriveKey', 'absent.json') === null, 'missing file is null');
const request = Buffer.from(JSON.stringify({test: 'request', pad: 'x'.repeat(1900)}, null, 2) + '\n');
fat.writeFile('DriveKey', 'unsigned-robinhood-transfer.json', request); expect['unsigned-robinhood-transfer.json'] = sha(request);
check(fat.readFile('DriveKey', 'unsigned-robinhood-transfer.json')!.equals(request), 'writes and reads back a request');
let threw = false; try {fat.writeFile('DriveKey', 'unsigned-robinhood-transfer.json', request);} catch {threw = true;} check(threw, 'refuses to overwrite');
// Many files: several clusters each, more folder entries than one cluster holds, then every second one removed.
for (let i = 0; i < 90; i++) {const data = randomBytes(1 + (i * 733) % 60000); fat.writeFile('DriveKey', 'selftest-long-file-name-' + i + '.json', data); expect['selftest-long-file-name-' + i + '.json'] = sha(data);}
fat.close(); fat = new Fat32(image, START, LENGTH, true);
for (let i = 0; i < 90; i += 2) {check(fat.remove('DriveKey', 'selftest-long-file-name-' + i + '.json'), 'remove ' + i); delete expect['selftest-long-file-name-' + i + '.json'];}
check(!fat.remove('DriveKey', 'selftest-long-file-name-0.json'), 'removing twice is false');
check(fat.remove('DriveKey', 'unsigned-robinhood-transfer.json'), 'removes the request');
const second = Buffer.from(JSON.stringify({test: 'second request', pad: 'y'.repeat(2100)}) + '\n');
fat.writeFile('DriveKey', 'unsigned-robinhood-transfer.json', second); expect['unsigned-robinhood-transfer.json'] = sha(second);
for (let i = 0; i < 20; i++) {const data = randomBytes(5000 + i); fat.writeFile('DriveKey', 'reuse-' + i + '.json', data); expect['reuse-' + i + '.json'] = sha(data);}
fat.close(); fat = new Fat32(image, START, LENGTH);
const names = fat.list('DriveKey')!.map(e => e.name).sort();
check(JSON.stringify(names) === JSON.stringify(Object.keys(expect).sort()), 'folder holds exactly the expected ' + names.length + ' files');
for (const [name, digest] of Object.entries(expect)) if (sha(fat.readFile('DriveKey', name)!) !== digest) throw Error('FAILED: content of ' + name);
console.log('ok   every file reads back with its own bytes'); fat.close();
writeFileSync(join(out, 'fat32-expected.json'), JSON.stringify(expect, null, 2) + '\n');
console.log('PASS node side, ' + names.length + ' files');
