// Build separate, unfunded inputs. No existing image, wallet or release is changed.
import {build, version as esbuildVersion} from 'esbuild';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, resolve, relative, dirname, extname, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {snarkjsPin} from './hinkal-local-prover-inventory.mjs';
const project = fileURLToPath(new URL('..', import.meta.url)), id = process.argv[2];
const candidatePattern = /^usb-20[0-9]{6}-r[1-9][0-9]*$/;
if (!candidatePattern.test(id || '') || ![3,4].includes(process.argv.length)) throw Error('New usb-YYYYMMDD-rN candidate identifier required.');
const reuseId = process.argv[3];
if (reuseId && (!candidatePattern.test(reuseId) || reuseId === id)) throw Error('Optional public-input reuse requires a different existing candidate identifier.');
const reusePath = reuseId ? join(project, 'outputs/usb-candidates', reuseId) : null;
const reuseRoot = reusePath ? await fs.realpath(reusePath) : null;
if (reuseRoot) {
  const samePath = (a,b) => process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
  const info = await fs.lstat(reusePath);
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(reuseRoot,reusePath)) throw Error('Ordinary prior public candidate directory required.');
}
const profile = JSON.parse(await fs.readFile(join(project, 'packaging/usb-profile.json'), 'utf8'));
if (profile.profile !== 'ethereum-solana-hinkal-usb-v1' || profile.networkSubmissionFromSigner !== false || profile.fundingReady !== false || profile.productionReady !== false) throw Error('Combined USB profile differs.');
const out = join(project, 'outputs/usb-candidates', id), root = join(out, 'input-rootfs');
await fs.mkdir(resolve(out, '..'), {recursive: true}); await fs.mkdir(out); await fs.mkdir(join(root, 'opt/drivekey'), {recursive: true});
const sources = new Set(['scripts/build-usb-candidate.mjs', 'scripts/stage-usb-candidate-linux.py', 'scripts/build-usb-image.py', 'scripts/build-usb-distribution.py', 'scripts/build-usb-single-image.py', 'scripts/security-interactive-image-init.py', 'scripts/security-interactive-storage.py', 'scripts/build-security-interactive-image.py', 'scripts/test-usb-image-boot.py', 'packaging/usb-profile.json', 'packaging/hinkal-standard-boot.json', 'packaging/usb-runtime-pins.json', 'package.json', 'pnpm-lock.yaml']);
for(const name of ['scripts/run-usb-vault-recovery.py','scripts/usb-vm-vault-exercise.py','scripts/hinkal-vm-vault-exercise.py','scripts/test-hinkal-image-boot.py'])sources.add(name);
const sha = b => createHash('sha256').update(b).digest('hex'), artifacts = {};
const dependencyRoot = await fs.realpath(join(project, 'node_modules'));
const captured = new Map();
const inside = (root, file) => {const name = relative(root, file); return name && !isAbsolute(name) && !name.split(/[\\/]/).includes('..');};
// Public frozen build inputs only. Reuse identical bytes without duplicating
// large proving assets; manifests and all post-build checks remain unchanged.
// The previous candidate is never opened for writing. New/changed files use wx.
async function writePublicInput(target, bytes) {
  await fs.mkdir(dirname(target), {recursive: true});
  if (reuseRoot) {
    const old = join(reuseRoot, relative(out, target));
    let info;
    try { info = await fs.lstat(old); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (info?.isFile() && !info.isSymbolicLink() && info.size === bytes.length) {
      const real = await fs.realpath(old);
      if (!inside(reuseRoot, real)) throw Error('Public build input escapes prior candidate.');
      if ((await fs.readFile(real)).equals(bytes)) {
        await fs.link(real, target);
        if (!(await fs.readFile(target)).equals(bytes)) throw Error('Reused public build input changed.');
        return;
      }
    }
  }
  await fs.writeFile(target, bytes, {flag: 'wx'});
}
async function writeBundle(result, target) {
  const files = result.outputFiles;
  if (files?.length !== 1 || resolve(files[0].path) !== resolve(target)) {
    throw Error('Expected exactly one fixed worker output.');
  }
  // Compile from captured inputs as usual, then reuse only identical public
  // bytes. Never overwrite a previous candidate or treat it as a backup.
  await writePublicInput(target, files[0].contents);
}
async function capture(file) {
  const real = await fs.realpath(file);
  if (!inside(project, real) && !inside(dependencyRoot, real)) throw Error('Build input outside project and installed dependency roots.');
  const bytes = await fs.readFile(real);
  if (bytes.length > 64 * 1024 * 1024) throw Error('Build input exceeds fixed size bound.');
  const previous = captured.get(real);
  if (previous && !previous.equals(bytes)) throw Error('Build input changed during compilation.');
  captured.set(real, bytes); return bytes;
}
// Capture the bytes the compiler actually loads, rather than hashing mutable
// dependency paths only after a bundle has already been produced.
const capturePlugin = {name: 'drivekey-immutable-inputs', setup(api) {
  api.onLoad({filter: /\.(?:[cm]?js|jsx|tsx?|json)$/}, async args => {
    const bytes=await capture(args.path);let contents=bytes;
    // The pinned browser distribution defines a local variable, not an ESM or
    // CommonJS export. Adapt its export at compile time; never eval source in
    // a worker or change the inventoried upstream asset bytes.
    if(resolve(args.path)===resolve(project,'public/hinkal-prover/snarkjs.min.js')){
      if(sha(bytes)!==snarkjsPin)throw Error('Pinned offline snarkjs runtime differs.');
      contents=Buffer.concat([bytes,Buffer.from('\nexport default snarkjs;\n')]);
    }
    return {contents,resolveDir:dirname(args.path),loader:({'.ts':'ts','.tsx':'tsx','.jsx':'jsx','.json':'json'})[extname(args.path)]??'js'};
  });
}};
sources.add('scripts/hinkal-local-prover-inventory.mjs');
for (const name of sources) await capture(join(project, name));
const targets = [
  ['scripts/usb-gui-worker.ts', 'drivekey-gui-worker.cjs'],
  ['offline-signer/customer-enrollment-key-worker.ts', 'drivekey-customer-enrollment-key-worker.cjs'],
  ['offline-signer/customer-enrollment-public-parser.ts', 'drivekey-customer-enrollment-public-parser.cjs'],
  ['offline-signer/usb-vault-key-worker.ts', 'drivekey-lifecycle-key-worker.cjs'],
  ['offline-signer/usb-vault-public-parser.ts', 'drivekey-lifecycle-public-parser.cjs'],
  ['offline-signer/hinkal-proof-worker.ts', 'drivekey-hinkal-proof-worker.cjs'],
  ['offline-signer/hinkal-proof-preparation-key-worker.ts', 'drivekey-hinkal-proof-preparation-key-worker.cjs'],
  ['offline-signer/hinkal-owned-self-public-parser.ts', 'drivekey-hinkal-owned-self-public-parser.cjs'],
  ...['enrollment', 'viewing', 'recipient', 'payment', 'swap', 'withdrawal', 'usdc-deposit', 'eth-deposit'].flatMap(kind => [
    [`offline-signer/hinkal-${kind}-public-parser.ts`, `drivekey-hinkal-${kind}-public-parser.cjs`],
    [`offline-signer/hinkal-${kind}-key-worker.ts`, `drivekey-hinkal-${kind}-key-worker.cjs`],
  ]),
  ['offline-signer/cctp-direct-public-parser.ts','drivekey-cctp-direct-public-parser.cjs'],
  ['offline-signer/cctp-direct-key-worker.ts','drivekey-cctp-direct-key-worker.cjs'],
  ...['eth-native', 'eth-trade', 'weth-conversion', 'lifi', 'robinhood-transfer'].flatMap(kind => [
    [`offline-signer/${kind}-public-parser-worker.ts`, `drivekey-${kind}-public-parser.cjs`],
    [`offline-signer/${kind}-key-worker.ts`, `drivekey-${kind}-key-worker.cjs`],
  ]),
];
const forbidden = /(?:^|\/)(?:hinkal-pilot[^/]*|husher[^/]*|robinhood[^/]*|jupiter[^/]*|lifi[^/]*|rules[^/]*|savings-(?:key|action|transaction|setup)[^/]*|trade-service\.ts|gui-dispatch\.ts)$/;
const publicLifi = /^(?:core\/lifi-(?:protocol|pins|current-pins)|offline-signer\/lifi-(?:boundary-codec|isolation|service|key-core|public-parser-worker|key-worker))\.ts$/;
// R101: only the Robinhood Chain transfer path (ETH and the two pinned tokens) is admitted. Every other robinhood* source stays forbidden.
const publicRobinhoodTransfer = /^(?:core\/robinhood-(?:transfer-protocol|proxy-identity)|offline-signer\/robinhood-transfer-(?:boundary-codec|isolation|service|key-core|public-parser-worker|key-worker))\.ts$/;
for (const [entry, name] of targets) {
  const result = await build({absWorkingDir: project, entryPoints: [entry], outfile: join(root, 'opt/drivekey', name), bundle: true,
    platform: 'node', format: 'cjs', target: 'node22', metafile: true, write: false, plugins: [capturePlugin]});
  for (const source of Object.keys(result.metafile.inputs)) {
    if (forbidden.test(source) && !publicLifi.test(source) && !publicRobinhoodTransfer.test(source)) throw Error('Unrequested worker dependency: ' + source);
    sources.add(source);
  }
  const path = 'opt/drivekey/' + name;
  await writeBundle(result, join(root, path));
  artifacts[path] = {sha256: sha(await fs.readFile(join(root, path))), role: 'Combined USB fixed worker', entry};
}
async function copy(source, destination) {
  await fs.mkdir(resolve(root, destination, '..'), {recursive: true});
  await writePublicInput(join(root, destination), await capture(join(project, source))); sources.add(source);
  artifacts[destination] = {sha256: sha(await fs.readFile(join(root, destination))), source};
}
for (const name of ['drivekey_customer_enrollment.py', 'drivekey_setup.py', 'drivekey_design_tokens.py', 'drivekey_usb_desktop.py', 'drivekey_usb_transaction.py', 'drivekey_robinhood_transaction.py', 'drivekey_hinkal_enrollment.py', 'drivekey_hinkal_viewing.py', 'drivekey_hinkal_recipient.py', 'drivekey_hinkal_transaction.py', 'drivekey_cctp_transaction.py']) await copy('packaging/' + name, 'opt/drivekey/' + name);
// Liquid-glass presentation: one plain-Tk module and its bundled PNG art (display only, no executable art).
await copy('packaging/drivekey_glass.py', 'opt/drivekey/drivekey_glass.py');
for (const name of (await fs.readdir(join(project, 'packaging/glass'))).sort()) {
  if (!/^[a-z0-9@-]+\.(?:png|json)$/.test(name)) throw Error('Unexpected glass art file: ' + name);
  await copy('packaging/glass/' + name, 'opt/drivekey/glass/' + name);
}
await copy('scripts/usb-image-desktop.py', 'opt/drivekey/usb-image-desktop.py');
await copy('scripts/candidate-launch-policy.py', 'opt/drivekey/drivekey-candidate-policy.py');
await copy('scripts/candidate-broker-launch.py', 'opt/drivekey/drivekey-candidate-broker.py');
await copy('packaging/drivekey_rtc.py', 'opt/drivekey/drivekey_rtc.py');
await copy('packaging/usb-profile.json', 'opt/drivekey/usb-profile.json');
await copy('LICENSE', 'opt/drivekey/LICENSES/DriveKey.txt');
const proofFiles=['commitment-verification-key.json','commitmentCalculator1x2-4.wasm','commitmentCalculator1x2_final-4.zkey','commitmentCalculator2x2-4.wasm','commitmentCalculator2x2_final-4.zkey','main-verification-key.json','mainEVMCircuit1x2x1-4.wasm','mainEVMCircuit1x2x1_final-4.zkey','mainEVMCircuit1x2x2-4.wasm','mainEVMCircuit1x2x2_final-4.zkey','mainEVMCircuit2x2x1-4.wasm','mainEVMCircuit2x2x1_final-4.zkey','payment-commitment-verification-key.json','payment-main-verification-key.json','withdrawal-main-verification-key.json'];
const proofManifest=JSON.parse((await capture(join(project,'public/hinkal-prover/manifest.json'))).toString('utf8'));sources.add('public/hinkal-prover/manifest.json');
for(const name of proofFiles){const bytes=await capture(join(project,'public/hinkal-prover',name)),p=proofManifest.files[name];if(!p||bytes.length!==p.bytes||sha(bytes)!==p.sha256)throw Error('Fixed offline proof source differs: '+name);await copy('public/hinkal-prover/'+name,'opt/drivekey/hinkal-prover/'+name);}
for(const name of ['NOTICE.txt','SNARKJS-COPYING.txt','source.zip'])await copy('public/hinkal-prover/'+name,'opt/drivekey/hinkal-prover/'+name);
for (const [path, text] of [
  ['etc/drivekey-candidate', id + '\n'], ['etc/drivekey-usb-profile', profile.profile + '\n'],
  ['etc/sysctl.d/99-drivekey-candidate.conf', 'kernel.core_pattern=core\n'],
  ['etc/security/limits.d/99-drivekey-candidate.conf', '* hard core 0\n* soft core 0\n'],
  ['opt/drivekey/CANDIDATE-NOTICE.txt', 'COMBINED USB\nEthereum ETH/USDC payments, bounded Uniswap V3 and ETH/WETH conversions, Hinkal ETH/USDC actions, direct Ethereum/Solana canonical-USDC CCTP reviewers, and Robinhood Chain (4663) ETH/WETH/USDG transfers.\nNo network submission, old $50 pilot admission, firmware enrollment or generic calldata signing.\nSigned Secure Boot components do not authenticate the unsigned initramfs or root filesystem.\n'],
]) {
  await fs.mkdir(resolve(root, path, '..'), {recursive: true}); await fs.writeFile(join(root, path), text, {flag: 'wx'});
  artifacts[path] = {sha256: sha(Buffer.from(text)), role: 'Combined USB candidate policy'};
}
const smoke = await build({absWorkingDir: project, entryPoints: ['scripts/usb-payload-check.ts'], outfile: join(out, 'candidate-smoke.cjs'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', metafile: true, write: false, plugins: [capturePlugin]});
await writeBundle(smoke, join(out, 'candidate-smoke.cjs'));
for (const source of Object.keys(smoke.metafile.inputs)) sources.add(source);
for (const source of sources) await capture(resolve(project, source));
const hashes = {}, dependencySources = {};
for (const [real, bytes] of [...captured].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
  if (!bytes.equals(await fs.readFile(real))) throw Error('Input changed before build manifest publication.');
  if (inside(dependencyRoot, real)) {
    const name = relative(dependencyRoot, real).split('\\').join('/');
    const target = join(out, 'dependency-sources', name);
    await writePublicInput(target, bytes);
    dependencySources[name] = sha(bytes);
  } else {
    const name = relative(project, real).split('\\').join('/');
    const target = join(out, 'project-sources', name);
    await writePublicInput(target, bytes);
    hashes[name] = sha(bytes);
  }
}
const plan = {kind: 'drivekey-candidate-inputs', profile: profile.profile, schemaVersion: 1, candidateId: id,
  allowedScopes: profile.allowedScopes, requiredButUnqualified: profile.requiredButUnqualified,
  sources: hashes, dependencySources, artifacts, fixtureHashes: {}, smokeSha256: sha(await fs.readFile(join(out, 'candidate-smoke.cjs'))),
  buildToolchain: {nodeVersion: process.version, nodeSha256: sha(await fs.readFile(process.execPath)), esbuildVersion},
  pinnedNode: {version: 'v22.23.3', sha256: 'fde6a4bf8d0562f7751d1a2d6cb9b417c4cfe107bbcb0aa3e9a24e125e348f48'},
  signed: false, bootValidated: false, fundingReady: false, productionReady: false};
await fs.writeFile(join(out, 'candidate-inputs.json'), JSON.stringify(plan, null, 2) + '\n', {flag: 'wx'});
console.log(JSON.stringify({out, profile: profile.profile, workers: targets.length, sourceFiles: Object.keys(hashes).length,
  dependencyFiles: Object.keys(dependencySources).length, imageBuilt: false, fundingReady: false}));
