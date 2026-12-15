// DriveKey R101 tester pack: local page for the Robinhood Chain fork trial.
// One process: starts the local chain copy (Anvil fork of chain 4663), serves the page on 127.0.0.1, moves the
// request and the signed answer between the page and the stick (a folder on a real stick, or the VM's disk image),
// and can start the stick VM. It holds no key and no passphrase, and it talks to no RPC other than the local one.
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, unlinkSync, renameSync, copyFileSync, openSync, closeSync, statfsSync} from 'node:fs';
import {createGunzip} from 'node:zlib';
import {createHash, randomBytes} from 'node:crypto';
import {dirname, join, extname, resolve} from 'node:path';
import {Transaction, getAddress} from 'ethers';
import {multiPublicSchema} from '../source/core/multi-public-schema';
import {RH_TRANSFER_FILES, validateRhTransfer, verifyRhTransferResponse, rhTransferReview, rhTransferFingerprint} from '../source/core/robinhood-transfer-protocol';
import {prepareRequest, submitSigned, fundWallet, tamperRequest, rpcFor, balances, balance, TAMPER_KINDS, type TamperKind, type Asset} from './rh-core';
import {Fat32} from './fat32';

const PACK = resolve(dirname(process.argv[1]), '..'), WORK = join(PACK, 'work'), PAGE = join(PACK, 'app', 'page'), BIN = join(PACK, 'bin'), STICK = join(PACK, 'stick');
const PORT = 8650, RPC_PORT = 8547, RPC = 'http://127.0.0.1:' + RPC_PORT, UPSTREAM = 'https://rpc.mainnet.chain.robinhood.com';
const IMAGE = join(WORK, 'stick.img'), LOCK = join(WORK, 'vm.lock'), STATE = join(WORK, 'state.json'), FOLDER = 'DriveKey';
const FORK_MAX_AGE_MS = 6 * 60_000;          // the public RPC drops old state after about 10 minutes
const TEST_RECIPIENT = getAddress('0x00000000000000000000000000000000000b1a4e');     // an address nobody is known to hold; local copy only
const REFUSAL: Record<TamperKind, {label: string; stickShows: string; asset: Asset}> = {
  chain: {label: 'Wrong chain (Ethereum 1)', stickShows: 'Wrong network.', asset: 'ETH'},
  implementation: {label: 'Changed token implementation', stickShows: 'Token does not match.', asset: 'USDG'},
  fee: {label: 'Fee above the limit', stickShows: 'Fee too high.', asset: 'ETH'},
  wallet: {label: 'Request for another wallet', stickShows: 'Other wallet.', asset: 'ETH'},
  plain: {label: 'Not a plain transfer (an approval)', stickShows: 'Not a plain transfer.', asset: 'USDG'},
  expired: {label: 'Expired request', stickShows: 'Request expired.', asset: 'ETH'},
};
mkdirSync(WORK, {recursive: true});
const log = (text: string) => {try {writeFileSync(join(WORK, 'trial.log'), new Date().toISOString() + ' ' + text + '\n', {flag: 'a'});} catch {/* log only */}};

// ---- Saved state: nothing secret. The wallet's public file, the open request and finished transfers. ----
type Attempt = {at: string; request: string; outcome: string};
type Saved = {stick: {mode: 'vm' | 'folder'; folder: string}; wallet: unknown | null; request: null | {body: unknown; bad: TamperKind | null; custom?: string; forkStart: number; preparedAt: number}; history: unknown[]; attempts: Attempt[]};
let saved: Saved = {stick: {mode: 'vm', folder: ''}, wallet: null, request: null, history: [], attempts: []};
try {saved = {...saved, ...JSON.parse(readFileSync(STATE, 'utf8'))};} catch {/* first run */}
const save = () => writeFileSync(STATE, JSON.stringify(saved, null, 2) + '\n');

// ---- Local chain copy ----
let anvil: ChildProcess | null = null, forkStart = 0, forkNote = '', forkBusy: Promise<void> | null = null;
async function rpcAlive() {try {return await rpcFor(RPC)('eth_chainId') === '0x1237';} catch {return false;}}
async function startFork() {
  if (anvil) {anvil.kill(); anvil = null; await new Promise(r => setTimeout(r, 800));}
  else if (await rpcAlive()) throw Error('Port ' + RPC_PORT + ' is already in use by another local chain. Close that program and try again.');
  const out = openSync(join(WORK, 'anvil.log'), 'a');
  anvil = spawn(join(BIN, 'anvil.exe'), ['--fork-url', UPSTREAM, '--port', String(RPC_PORT), '--host', '127.0.0.1'], {stdio: ['ignore', out, out], windowsHide: true});
  closeSync(out);
  const mine = anvil; mine.on('exit', () => {if (anvil === mine) anvil = null;});
  for (let i = 0; i < 120; i++) {
    if (anvil !== mine) throw Error('The local chain copy stopped while starting. Check the internet connection and try again.');
    if (await rpcAlive()) {forkStart = Date.now(); log('fork started'); return;}
    await new Promise(r => setTimeout(r, 500));
  }
  throw Error('The local chain copy did not start in 60 seconds. Check the internet connection and try again.');
}
/** A running fork young enough to read new accounts. A restart loses fork state, so the test balances are set again. */
async function freshFork(allowRestart = true) {
  while (forkBusy) await forkBusy;
  const stale = !anvil || !(await rpcAlive()) || (allowRestart && Date.now() - forkStart > FORK_MAX_AGE_MS);
  if (!stale) return;
  const had = forkStart !== 0;
  forkBusy = (async () => {
    await startFork();
    if (saved.wallet) {await fundWallet({rpcUrl: RPC, wallet: saved.wallet}); if (had) forkNote = 'The local chain copy was restarted (it can read new accounts for about 10 minutes). Test balances were set again; earlier test transfers are gone.';}
  })();
  try {await forkBusy;} finally {forkBusy = null;}
}
const staleState = (error: unknown) => /historical state|not available|missing trie node|state .* pruned|fetch failed|ECONNRESET|timeout/i.test(String((error as Error)?.message ?? error));
async function withFreshFork<T>(work: () => Promise<T>): Promise<T> {
  await freshFork();
  try {return await work();}
  catch (error) {if (!staleState(error)) throw error; forkStart = 0; await freshFork(); return await work();}
}

// ---- The stick: a DriveKey folder on a real stick, or the exchange partition of the VM's disk image ----
function vmRunning() {
  try {const pid = Number(readFileSync(LOCK, 'utf8')); if (pid === process.pid ? vm !== null : (process.kill(pid, 0), true)) return true;} catch {/* not running */}
  try {if (existsSync(LOCK)) unlinkSync(LOCK);} catch {/* stale lock */}
  return false;
}
const imageInfo = () => JSON.parse(readFileSync(join(STICK, 'image.json'), 'utf8')) as {gz: string; expandedBytes: number; expandedSHA256: string; exchangeStartBytes: number; exchangeLengthBytes: number};
function onStick<T>(writable: boolean, work: (stick: {read(name: string): Buffer | null; write(name: string, data: Buffer): void; remove(name: string): boolean; names(): string[] | null}) => T): T {
  if (saved.stick.mode === 'folder') {
    const dir = saved.stick.folder;
    if (!dir || !existsSync(dir)) throw Error('The stick folder was not found. Plug the stick in and choose it again.');
    return work({read: name => existsSync(join(dir, name)) ? readFileSync(join(dir, name)) : null, write: (name, data) => writeFileSync(join(dir, name), data, {flag: 'wx'}),
      remove: name => existsSync(join(dir, name)) ? (unlinkSync(join(dir, name)), true) : false, names: () => readdirSync(dir)});
  }
  if (!existsSync(IMAGE)) throw Error('The stick VM has not been started yet. Start the stick first.');
  if (vmRunning()) throw Error('The stick VM is running. On the stick choose Shut down, then try again.');
  const info = imageInfo(), fat = new Fat32(IMAGE, info.exchangeStartBytes, info.exchangeLengthBytes, writable);
  try {return work({read: name => fat.readFile(FOLDER, name), write: (name, data) => fat.writeFile(FOLDER, name, data), remove: name => fat.remove(FOLDER, name), names: () => fat.list(FOLDER)?.map(e => e.name) ?? null});}
  finally {fat.close();}
}
function findStickFolders() {
  const found: string[] = [];
  for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {const dir = letter + ':\\' + FOLDER; try {if (statSync(dir).isDirectory()) found.push(dir);} catch {/* no such drive */}}
  return found;
}

// ---- The stick VM ----
let vm: ChildProcess | null = null, imageProgress: {done: number; total: number} | null = null, imageError = '', vmStartedAt = 0, stickNote = '';
async function prepareImage() {
  if (existsSync(IMAGE)) return;
  const info = imageInfo(), part = IMAGE + '.part', hash = createHash('sha256'); let done = 0;
  imageProgress = {done: 0, total: info.expandedBytes};
  try {
    await new Promise<void>((ok, fail) => {
      const out = createWriteStream(part), unzip = createGunzip();
      unzip.on('data', (chunk: Buffer) => {hash.update(chunk); done += chunk.length; imageProgress = {done, total: info.expandedBytes};});
      createReadStream(join(STICK, info.gz)).on('error', fail).pipe(unzip).on('error', fail).pipe(out).on('error', fail).on('finish', () => ok());
    });
    if (done !== info.expandedBytes || hash.digest('hex') !== info.expandedSHA256) throw Error('The stick image in this pack is damaged (checksum differs). Copy the pack again.');
    renameSync(part, IMAGE); log('stick image expanded and verified');
  } catch (error) {try {unlinkSync(part);} catch {/* nothing to remove */} throw error;}
  finally {imageProgress = null;}
}
const wslPath = (path: string) => '/mnt/' + path[0].toLowerCase() + path.slice(2).replace(/\\/g, '/');
const quote = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'";
function findQemu(): {kind: 'windows'; exe: string; code: string; vars: string} | {kind: 'wsl'; code: string; vars: string} | {kind: 'none'; help: string} {
  const places = [process.env.ProgramFiles && join(process.env.ProgramFiles, 'qemu'), 'C:\\Program Files\\qemu', 'C:\\qemu'].filter(Boolean) as string[];
  for (const dir of places) {
    const exe = join(dir, 'qemu-system-x86_64.exe'), code = join(dir, 'share', 'edk2-x86_64-code.fd'), vars = join(dir, 'share', 'edk2-i386-vars.fd');
    if (existsSync(exe) && existsSync(code) && existsSync(vars)) return {kind: 'windows', exe, code, vars};
  }
  const probe = spawnSync('wsl.exe', ['-u', 'root', '-e', 'sh', '-c', 'command -v qemu-system-x86_64 >/dev/null 2>&1 && for d in /usr/share/OVMF /usr/share/edk2/ovmf; do for s in _4M ""; do if [ -r $d/OVMF_CODE$s.fd ] && [ -r $d/OVMF_VARS$s.fd ]; then echo $d/OVMF_CODE$s.fd $d/OVMF_VARS$s.fd; exit 0; fi; done; done; exit 1'], {encoding: 'utf8', timeout: 30000, windowsHide: true});
  const line = (probe.stdout ?? '').trim().split(/\r?\n/).pop() ?? '';
  if (probe.status === 0 && line.includes(' ')) {const [code, vars] = line.split(' '); return {kind: 'wsl', code, vars};}
  return {kind: 'none', help: 'QEMU was not found. Install one of these, then try again:\n  A) QEMU for Windows from https://www.qemu.org/download/#windows (default folder), or\n  B) WSL with QEMU: in an administrator PowerShell run  wsl --install -d Debian  then, inside Debian,  sudo apt install qemu-system-x86 qemu-system-gui ovmf\nThis pack downloads and installs nothing itself. A real USB stick needs no QEMU.'};
}
/** The stick reads the hardware clock as Warsaw local time, so the VM is given exactly that, wherever the tester is. */
function warsawNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(new Date()).map(x => [x.type, x.value]));
  return p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second;
}
async function startVm(): Promise<ChildProcess> {
  if (vmRunning()) throw Error('The stick VM is already running.');
  const qemu = findQemu(); if (qemu.kind === 'none') throw Error(qemu.help);
  await prepareImage();
  const common = (image: string, code: string, vars: string) => ['-name', 'DriveKey stick (trial VM)', '-m', '3072', '-smp', '2', '-nodefaults', '-nic', 'none', '-vga', 'std', '-no-reboot',
    '-device', 'virtio-rng-pci', '-device', 'qemu-xhci,id=xhci', '-device', 'usb-tablet,bus=xhci.0', '-rtc', 'base=' + warsawNow() + ',clock=rt',
    '-drive', 'if=none,id=bootusb,format=raw,file=' + image, '-device', 'usb-storage,bus=xhci.0,drive=bootusb,bootindex=1', '-boot', 'order=c',
    '-drive', 'if=pflash,format=raw,readonly=on,file=' + code, '-drive', 'if=pflash,format=raw,file=' + vars];
  let child: ChildProcess;
  if (qemu.kind === 'windows') {
    const vars = join(WORK, 'vm-vars.fd'); copyFileSync(qemu.vars, vars);
    child = spawn(qemu.exe, ['-machine', 'q35', '-accel', 'whpx', '-accel', 'tcg', '-cpu', 'max', '-display', 'gtk', ...common(IMAGE, qemu.code, vars)], {stdio: 'ignore'});
  } else {
    // Test hook (off unless set by the test run): a local control socket inside WSL, so a test can click, press keys and take pictures of the stick window.
    const testMonitor = process.env.DRIVEKEY_TRIAL_TEST_MONITOR === '1' ? ['-qmp', 'unix:/tmp/drivekey-trial-qmp.sock,server=on,wait=off'] : [];
    // The window opens at the stick's own size (1280x800). zoom-to-fit=on was tried and opened it at 692x595, so it is left to the View menu.
    const args = ['-machine', 'q35,accel=kvm:tcg', '-cpu', 'max', '-display', 'gtk', ...testMonitor, ...common(wslPath(IMAGE), qemu.code, '/tmp/drivekey-trial-vars.fd')];
    const script = 'cp ' + quote(qemu.vars) + ' /tmp/drivekey-trial-vars.fd && export DISPLAY=${DISPLAY:-:0} && exec qemu-system-x86_64 ' + args.map(quote).join(' ') + ' 2>>' + quote(wslPath(join(WORK, 'vm.log')));
    child = spawn('wsl.exe', ['-u', 'root', '-e', 'sh', '-c', script], {stdio: 'ignore', windowsHide: true});
  }
  writeFileSync(LOCK, String(process.pid)); vm = child; vmStartedAt = Date.now(); stickNote = ''; log('stick VM started (' + qemu.kind + ')');
  child.on('exit', code => {if (vm === child) vm = null; try {unlinkSync(LOCK);} catch {/* already gone */} log('stick VM ended, code ' + code);
    if (code !== 0 && Date.now() - vmStartedAt < 30_000) {let last = ''; try {last = readFileSync(join(WORK, 'vm.log'), 'utf8').trim().split(/\r?\n/).pop() ?? '';} catch {/* no log */}
      stickNote = 'The stick VM stopped right after starting. Press "Check my PC" below.' + (last ? '\nLast line from the VM: ' + last.slice(0, 200) : '');}
    else afterVm();});
  child.on('error', () => {if (vm === child) vm = null; try {unlinkSync(LOCK);} catch {/* already gone */}});
  return child;
}

// ---- Steps ----
const walletView = () => {if (!saved.wallet) return null; const w = multiPublicSchema.parse(saved.wallet); return {address: getAddress(w.evmAddress), deviceId: w.deviceId};};
function readWallet() {
  const bytes = onStick(false, stick => stick.read('wallet-multi-public.json'));
  if (!bytes) throw Error('No wallet on the stick yet. Boot the stick, create a wallet there, choose Shut down, then read again.');
  const wallet = multiPublicSchema.parse(JSON.parse(bytes.toString('utf8')));
  if (saved.wallet && multiPublicSchema.parse(saved.wallet).deviceId !== wallet.deviceId) {saved.request = null; saved.history = [];}
  saved.wallet = wallet; save();
}
/** When the stick VM window closes: read the wallet without a press, and note what the stick did with the open request. */
function afterVm() {
  if (saved.stick.mode !== 'vm') return;
  try {
    if (!saved.wallet) {try {readWallet(); log('wallet read after the stick shut down');} catch (error) {stickNote = /No wallet on the stick/.test(String((error as Error).message)) ? 'The stick shut down without a wallet. Start it again and create one.' : plain(error);}}
    if (saved.request) {
      const answer = onStick(false, stick => stick.read(RH_TRANSFER_FILES.response));
      const what = saved.request.bad ? 'Must refuse: ' + REFUSAL[saved.request.bad].label : saved.request.custom ? 'Edited: ' + saved.request.custom : 'Transfer ' + String((saved.request.body as {asset?: string}).asset ?? '');
      let outcome = 'No signed file (refused, cancelled or not opened)';
      if (answer) {try {verifyRhTransferResponse(JSON.parse(answer.toString('utf8')), saved.request.body, saved.wallet); outcome = 'Signed, and the signed file matches the request';} catch {outcome = 'A signed file is on the stick but does not pass the online check';}}
      saved.attempts.unshift({at: new Date().toISOString(), request: what, outcome}); saved.attempts = saved.attempts.slice(0, 40); save();
    }
  } catch (error) {log('after VM: ' + String((error as Error).message).slice(0, 300));}
}
function putOnStick(body: unknown) {
  // The answer to an earlier request goes too: left there, it would be taken for the answer to this one.
  onStick(true, stick => {stick.remove(RH_TRANSFER_FILES.request); stick.remove(RH_TRANSFER_FILES.response); stick.write(RH_TRANSFER_FILES.request, Buffer.from(JSON.stringify(body, null, 2) + '\n'));
    const back = stick.read(RH_TRANSFER_FILES.request); if (!back || JSON.stringify(JSON.parse(back.toString('utf8'))) !== JSON.stringify(body)) throw Error('The request read back from the stick differs.');});
}
async function prepare(input: {asset?: string; to?: string; amount?: string}, bad: TamperKind | null) {
  if (!saved.wallet) throw Error('Read the wallet from the stick first.');
  const asset = (bad ? REFUSAL[bad].asset : input.asset ?? 'ETH') as Asset, to = (input.to ?? '').trim() || TEST_RECIPIENT, amount = (input.amount ?? '').trim() || (asset === 'USDG' ? '1.5' : asset === 'WETH' ? '0.002' : '0.001');
  onStick(false, stick => stick.names());                               // fails early when the stick cannot be written now
  const {request} = await withFreshFork(async () => {
    const made = await prepareRequest({rpcUrl: RPC, wallet: saved.wallet, asset, to, amount});
    const rpc = rpcFor(RPC); await balance(rpc, asset, made.request.recipient); await balance(rpc, 'ETH', made.request.recipient);   // read now, while the fork can
    return made;
  });
  const body = bad ? tamperRequest(request, bad).request : request;
  putOnStick(body);
  saved.request = {body, bad, forkStart, preparedAt: Date.now()}; save();
}
// ---- Tweak tools: the open request as an editable sheet, with the transaction decoded so any field can be changed ----
function editable(body: unknown) {
  const request = JSON.parse(JSON.stringify(body)) as Record<string, unknown>; let transaction: Record<string, string | number> | null = null;
  try {
    const tx = Transaction.from(String(request.unsignedTransaction));
    transaction = {chainId: Number(tx.chainId), nonce: tx.nonce, to: tx.to ?? '', value: tx.value.toString(), data: tx.data, gasLimit: tx.gasLimit.toString(), maxFeePerGas: (tx.maxFeePerGas ?? 0n).toString(), maxPriorityFeePerGas: (tx.maxPriorityFeePerGas ?? 0n).toString()};
  } catch {/* not a transaction the page can decode: edit unsignedTransaction itself */}
  return {request, transaction};
}
function tweakView() {
  let unsigned: string | null = null, signed: string | null = null, note = '';
  try {onStick(false, stick => {unsigned = stick.read(RH_TRANSFER_FILES.request)?.toString('utf8') ?? null; signed = stick.read(RH_TRANSFER_FILES.response)?.toString('utf8') ?? null;});}
  catch (error) {note = plain(error);}
  return {sheet: saved.request ? editable(saved.request.body) : null, unsigned, signed, note, files: RH_TRANSFER_FILES};
}
/** Saves an edited request to the stick exactly as given. With "recompute", the fingerprint is made to fit the edit, as someone in control of this PC would do. */
function custom(input: Record<string, string>) {
  if (!saved.wallet) throw Error('Read the wallet from the stick first.');
  let sheet: any; try {sheet = JSON.parse(input.json ?? '');} catch {throw Error('The edited request is not valid JSON.');}
  if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet)) throw Error('The edited request must be a JSON object.');
  const whole = sheet.request && typeof sheet.request === 'object' && !Array.isArray(sheet.request), request: Record<string, unknown> = {...(whole ? sheet.request : sheet)};
  if (whole && sheet.transaction) {
    const t = sheet.transaction;
    try {request.unsignedTransaction = Transaction.from({type: 2, chainId: BigInt(t.chainId), nonce: Number(t.nonce), to: t.to || null, value: BigInt(t.value), data: String(t.data), gasLimit: BigInt(t.gasLimit), maxFeePerGas: BigInt(t.maxFeePerGas), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas)}).unsignedSerialized;}
    catch {throw Error('The transaction fields cannot be encoded. Check "to", "data" and the numbers.');}
  }
  if (input.fingerprint === 'recompute') {
    try {delete request.fingerprint; request.fingerprint = rhTransferFingerprint(request as never);}
    catch {throw Error('The fingerprint cannot be recomputed for these fields. Untick "Recompute the fingerprint" to send the request as it is.');}
  }
  onStick(false, stick => stick.names());
  putOnStick(request);
  saved.request = {body: request, bad: null, custom: (input.note ?? '').replace(/\s+/g, ' ').slice(0, 80) || 'edited request', forkStart, preparedAt: Date.now()}; save();
}
function startOver() {
  if (vmRunning()) throw Error('The stick VM is running. On the stick choose Shut down first.');
  if (saved.stick.mode === 'vm') for (const file of [IMAGE, IMAGE + '.part', join(WORK, 'vm-vars.fd')]) try {unlinkSync(file);} catch {/* not there */}
  saved.wallet = null; saved.request = null; saved.history = []; saved.attempts = []; stickNote = ''; save(); log('start over: fresh stick');
}

// ---- Check my PC: what the stick VM needs, and one command for each thing that is missing ----
type Check = {name: string; state: 'ok' | 'fix' | 'note'; detail: string; fix?: string};
async function checkPc(): Promise<Check[]> {
  const rows: Check[] = [], qemu = findQemu();
  const inWsl = (script: string) => spawnSync('wsl.exe', ['-u', 'root', '-e', 'sh', '-c', script], {encoding: 'utf8', timeout: 30000, windowsHide: true});
  const linux = inWsl('echo ready').stdout?.includes('ready') ?? false;
  if (qemu.kind === 'windows') rows.push({name: 'QEMU', state: 'note', detail: 'QEMU for Windows found at ' + dirname(qemu.exe) + '. This path was not tested by DriveKey; WSL with QEMU was.'});
  else if (qemu.kind === 'wsl') {
    rows.push({name: 'QEMU', state: 'ok', detail: 'Found in WSL, with UEFI firmware.'});
    const seen = inWsl('qemu-system-x86_64 -display help 2>/dev/null | grep -qx gtk && echo window; test -d /mnt/wslg && echo wslg; test -w /dev/kvm && echo kvm').stdout ?? '';
    rows.push(seen.includes('window') ? {name: 'QEMU window', state: 'ok', detail: 'The window part of QEMU is installed.'}
      : {name: 'QEMU window', state: 'fix', detail: 'QEMU is installed without its window part.', fix: 'wsl -u root -e sh -c "apt-get update && apt-get install -y qemu-system-gui"'});
    rows.push(seen.includes('wslg') ? {name: 'Linux windows on this PC', state: 'ok', detail: 'WSL can show Linux windows (WSLg).'}
      : {name: 'Linux windows on this PC', state: 'fix', detail: 'This WSL cannot show Linux windows.', fix: 'wsl --update'});
    rows.push(seen.includes('kvm') ? {name: 'Speed', state: 'ok', detail: 'Hardware virtualisation is on. The stick starts in under a minute.'}
      : {name: 'Speed', state: 'note', detail: 'Hardware virtualisation is not available to WSL. The stick still works but can take several minutes to start.'});
  } else if (linux) rows.push({name: 'QEMU', state: 'fix', detail: 'WSL is installed, QEMU is not.', fix: 'wsl -u root -e sh -c "apt-get update && apt-get install -y qemu-system-x86 qemu-system-gui ovmf"'});
  else rows.push({name: 'QEMU', state: 'fix', detail: 'Neither WSL nor QEMU was found. Run this in an administrator PowerShell, restart the PC, then press Check again.', fix: 'wsl --install -d Debian'});
  try {const disk = statfsSync(PACK), free = Number(disk.bavail) * Number(disk.bsize) / 2 ** 30, need = existsSync(IMAGE) ? 0.3 : 1.5;
    rows.push(free >= need ? {name: 'Disk space', state: 'ok', detail: free.toFixed(1) + ' GB free where the pack is.'} : {name: 'Disk space', state: 'fix', detail: 'Only ' + free.toFixed(1) + ' GB free where the pack is; the stick image needs ' + need + ' GB. Free some space or move the pack.'});} catch {/* cannot be read here */}
  const chain = await rpcAlive();
  rows.push(anvil && chain ? {name: 'Local chain copy', state: 'ok', detail: 'Running on this PC (port ' + RPC_PORT + ').'}
    : chain ? {name: 'Local chain copy', state: 'fix', detail: 'Port ' + RPC_PORT + ' is used by another program. Close it, then start START-TRIAL.cmd again.'}
    : {name: 'Local chain copy', state: process.argv[2] === 'check' ? 'note' : 'fix', detail: process.argv[2] === 'check' ? 'Starts with START-TRIAL.cmd. It needs the internet to copy the chain.' : 'Not running. Check the internet connection and start START-TRIAL.cmd again.'});
  return rows;
}

function signedOnStick(): {found: boolean; problem?: string} {
  if (!saved.request) return {found: false};
  try {
    const bytes = onStick(false, stick => stick.read(RH_TRANSFER_FILES.response)); if (!bytes) return {found: false};
    if (saved.request.bad) return {found: true, problem: 'The stick signed a request it should have refused. Stop and report this.'};
    verifyRhTransferResponse(JSON.parse(bytes.toString('utf8')), saved.request.body, saved.wallet); return {found: true};
  } catch (error) {
    const text = String((error as Error).message);
    if (/VM is running|not been started|folder was not found/.test(text)) return {found: false, problem: text};
    return {found: false, problem: /context mismatch/i.test(text) ? 'The stick holds the answer to an earlier request. Sign the new request on the stick.' : /expired/i.test(text) ? 'The request expired (20 minutes). Prepare a new one.' : 'The signed file on the stick does not match this request.'};
  }
}
async function submit() {
  if (!saved.request || saved.request.bad) throw Error('There is no signable request. Prepare one first.');
  const bytes = onStick(false, stick => stick.read(RH_TRANSFER_FILES.response));
  if (!bytes) throw Error('No signed file on the stick yet. Sign the request on the stick, choose Shut down, then submit.');
  const request = validateRhTransfer(saved.request.body), response = JSON.parse(bytes.toString('utf8'));
  await freshFork(false);
  if (saved.request.forkStart !== forkStart) {                           // the fork was restarted after Prepare: balances again, and the nonce must still fit
    await fundWallet({rpcUrl: RPC, wallet: saved.wallet}); saved.request.forkStart = forkStart;
  }
  const nonce = Number(BigInt(await rpcFor(RPC)('eth_getTransactionCount', [request.from, 'latest']) as string));
  if (nonce !== Transaction.from(request.unsignedTransaction).nonce) throw Error('The local chain copy changed since this request was prepared. Prepare a new request.');
  const result = await submitSigned({rpcUrl: RPC, request, wallet: saved.wallet, response});
  saved.history.unshift({...result, at: new Date().toISOString()}); saved.history = saved.history.slice(0, 20); saved.request = null; save();
  return result;
}
function plain(error: unknown) {
  const text = String((error as Error)?.message ?? error);
  if (/ZodError|invalid_type|invalid_literal|Expected/.test(text) && text.length > 200) return 'A file on the stick has an unexpected format.';
  if (/insufficient funds|holds less/i.test(text)) return 'The wallet does not hold enough for this transfer. Use "Give test balances" first.';
  if (/nonce too (low|high)/i.test(text)) return 'The local chain copy changed since this request was prepared. Prepare a new request.';
  if (/fetch failed|ECONNREFUSED/i.test(text)) return 'The local chain copy is not answering. Check the internet connection and try again.';
  return text.replace(/\s+/g, ' ').slice(0, 400);
}
async function state() {
  const wallet = walletView(); let held: Record<string, string> | null = null, block = 0;
  if (anvil && !forkBusy) try {const rpc = rpcFor(RPC); block = Number(BigInt(await rpc('eth_blockNumber') as string)); if (wallet) held = await balances(rpc, wallet.address);} catch {/* fork not ready */}
  const request = saved.request ? (() => {
    let review: Record<string, string> | null = null; try {review = rhTransferReview(saved.request!.body, false);} catch {/* a request made to be refused has no review */}
    const body = saved.request!.body as {expiresAt?: unknown; asset?: unknown; recipient?: unknown};
    return {review, bad: saved.request!.bad, badLabel: saved.request!.bad ? REFUSAL[saved.request!.bad].label : null, stickShows: saved.request!.bad ? REFUSAL[saved.request!.bad].stickShows : null,
      custom: saved.request!.custom ?? null, asset: String(body.asset ?? ''), recipient: String(body.recipient ?? ''), expiresAt: String(body.expiresAt ?? ''), file: RH_TRANSFER_FILES.request};
  })() : null;
  const running = vmRunning();
  return {fork: {running: !!anvil && !forkBusy, starting: !!forkBusy, ageSeconds: forkStart ? Math.round((Date.now() - forkStart) / 1000) : null, block, note: forkNote, where: 'Local copy of Robinhood Chain 4663 on this PC. Not the real chain.'},
    stick: {mode: saved.stick.mode, folder: saved.stick.folder, folders: saved.stick.mode === 'folder' ? findStickFolders() : [], vmRunning: running, vmSeconds: running && vmStartedAt ? Math.round((Date.now() - vmStartedAt) / 1000) : null, note: stickNote, imageReady: existsSync(IMAGE), imageProgress, imageError},
    wallet, balances: held, request, signed: request && !running ? signedOnStick() : {found: false}, history: saved.history, attempts: saved.attempts,
    refusals: TAMPER_KINDS.map(kind => ({kind, label: REFUSAL[kind].label, stickShows: REFUSAL[kind].stickShows})), testRecipient: TEST_RECIPIENT};
}

// ---- HTTP: this PC only ----
const token = randomBytes(18).toString('hex');
const TYPES: Record<string, string> = {'.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf'};
function send(res: ServerResponse, code: number, body: unknown) {res.writeHead(code, {'content-type': 'application/json', 'cache-control': 'no-store'}); res.end(JSON.stringify(body));}
async function bodyOf(req: IncomingMessage) {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of req) {size += chunk.length; if (size > 65536) throw Error('Request too large.'); chunks.push(chunk);}
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, string> : {};
}
let working = false;
const actions: Record<string, (input: Record<string, string>) => Promise<unknown>> = {
  '/api/stick': async input => {
    if (input.mode !== 'vm' && input.mode !== 'folder') throw Error('Choose the VM or a real stick.');
    const folder = input.mode === 'folder' ? (input.folder || findStickFolders()[0] || '') : '';
    if (input.mode === 'folder' && (!folder || !/^[A-Za-z]:\\/.test(folder) || !existsSync(folder))) throw Error('No stick with a DriveKey folder was found. Plug the stick in (after it has created a wallet) and try again.');
    if (saved.stick.mode !== input.mode || saved.stick.folder !== folder) {saved.wallet = null; saved.request = null;}      // another stick: its wallet is read again
    saved.stick = {mode: input.mode, folder}; save(); return {};
  },
  '/api/vm/start': async () => {imageError = ''; try {await startVm();} catch (error) {imageError = plain(error); throw error;} return {};},
  '/api/wallet/read': async () => {readWallet(); return {};},
  '/api/fund': async () => {if (!saved.wallet) throw Error('Read the wallet from the stick first.'); forkNote = ''; return await withFreshFork(() => fundWallet({rpcUrl: RPC, wallet: saved.wallet}));},
  '/api/prepare': async input => {forkNote = ''; await prepare(input, null); return {};},
  '/api/bad': async input => {if (!TAMPER_KINDS.includes(input.kind as TamperKind)) throw Error('Unknown test request.'); forkNote = ''; await prepare({}, input.kind as TamperKind); return {};},
  '/api/submit': async () => await submit(),
  '/api/clear': async () => {saved.request = null; save(); return {};},
  '/api/custom': async input => {forkNote = ''; custom(input); return {};},
  '/api/reset': async () => {startOver(); return {};},
};
const server = createServer(async (req, res) => {
  try {
    const host = req.headers.host ?? '', url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (host !== '127.0.0.1:' + PORT && host !== 'localhost:' + PORT) {res.writeHead(403); res.end(); return;}
    if (req.method === 'GET' && url.pathname === '/api/state') {send(res, 200, await state()); return;}
    if (req.method === 'GET' && url.pathname === '/api/tweak') {send(res, 200, tweakView()); return;}
    if (req.method === 'GET' && url.pathname === '/api/check') {send(res, 200, await checkPc()); return;}
    // START-STICK-VM.cmd on this PC may ask the page's process to start the VM (so the page knows the VM state).
    // It carries no token; a browser page from elsewhere always sends an Origin header and is refused.
    const fromCmd = url.pathname === '/api/vm-from-cmd' && !req.headers.origin, path = fromCmd ? '/api/vm/start' : url.pathname;
    if (req.method === 'POST' && actions[path]) {
      if (!fromCmd && req.headers['x-trial-token'] !== token) {send(res, 403, {error: 'Reload the page.'}); return;}
      if (working) {send(res, 200, {ok: false, error: 'Another step is still running. Wait for it to finish.'}); return;}
      working = true;
      try {send(res, 200, {ok: true, result: await actions[path](await bodyOf(req))});}
      catch (error) {log(url.pathname + ' failed: ' + String((error as Error)?.message ?? error).slice(0, 500)); send(res, 200, {ok: false, error: plain(error)});}
      finally {working = false;}
      return;
    }
    if (req.method === 'GET') {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!/^[A-Za-z0-9._/-]+$/.test(name) || name.includes('..') || !TYPES[extname(name)] || !existsSync(join(PAGE, name))) {res.writeHead(404); res.end(); return;}
      let data = readFileSync(join(PAGE, name)); if (name === 'index.html') data = Buffer.from(data.toString('utf8').replace('__TRIAL_TOKEN__', token));
      res.writeHead(200, {'content-type': TYPES[extname(name)], 'cache-control': 'no-store'}); res.end(data); return;
    }
    res.writeHead(405); res.end();
  } catch (error) {try {send(res, 500, {error: plain(error)});} catch {/* response already sent */}}
});
function stop() {try {anvil?.kill();} catch {/* already gone */} process.exit(0);}

if (process.argv[2] === 'check') {
  // CHECK-PC.cmd: the same list the page shows, in a console window.
  checkPc().then(rows => {
    console.log('DriveKey trial: check of this PC\n');
    for (const row of rows) console.log((row.state === 'ok' ? '[ OK ]  ' : row.state === 'fix' ? '[ FIX ] ' : '[ NOTE ] ') + row.name + ': ' + row.detail + (row.fix ? '\n         Paste this into PowerShell:  ' + row.fix : ''));
    console.log(rows.some(row => row.state === 'fix') ? '\nFix the lines marked FIX, then run this check again.' : '\nThis PC is ready. Start START-TRIAL.cmd.');
  });
} else if (process.argv[2] === 'vm') {
  // START-STICK-VM.cmd: through the running page when there is one (so it knows the VM state), else on its own.
  (async () => {
    try {
      const page = await fetch('http://127.0.0.1:' + PORT + '/api/vm-from-cmd', {method: 'POST'}).then(r => r.json()).catch(() => null) as {ok?: boolean; error?: string} | null;
      if (page) {console.log(page.ok ? 'The stick VM is starting in its own window.' : String(page.error)); return;}
      console.log('Preparing the stick VM (the first start expands the image, about a minute)...');
      const child = await startVm(); console.log('The stick VM is running in its own window. Close this window only after the stick has shut down.');
      await new Promise(r => child.on('exit', r));
    } catch (error) {console.log(String((error as Error).message)); process.exitCode = 1;}
  })();
} else {
  server.on('error', error => {console.log((error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'The trial page is already running: http://127.0.0.1:' + PORT + '/' : String(error)); process.exit(1);});
  server.listen(PORT, '127.0.0.1', () => {
    console.log('DriveKey Robinhood Chain trial (local copy only)\nPage: http://127.0.0.1:' + PORT + '/\nKeep this window open while you test. Close it to stop.');
    if (!process.env.DRIVEKEY_TRIAL_NO_BROWSER) spawn('cmd.exe', ['/c', 'start', '', 'http://127.0.0.1:' + PORT + '/'], {stdio: 'ignore', windowsHide: true});
    freshFork().catch(error => {forkNote = plain(error); log('fork start failed: ' + forkNote);});
  });
  process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGHUP', stop);
}
