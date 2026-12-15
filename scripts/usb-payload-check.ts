import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {decodeCombinedUsbCommand} from '../offline-signer/usb-dispatch';
import {USB_PROFILE, USB_SCOPES} from '../offline-signer/usb-profile';
import {createHash,webcrypto} from 'node:crypto';
import {originalPrivateProofFixedArtifacts} from '../core/qualification-hinkal-private-proof-artifacts';
import snarkjs from '../public/hinkal-prover/snarkjs.min.js';
import proven from '../tests/fixtures/hinkal/local-browser-proof.json';
import {hinkalSolidityProofForVerification} from '../core/hinkal-local-proof-bundle';
const root = process.argv[2];
if (!root) throw Error('Payload root required.');
const entries = readdirSync(join(root, 'opt/drivekey'));
if (entries.some(name => /jupiter|savings|husher|robinhood|across|rules|nonce|hinkal-pilot|multi-key/.test(name))) throw Error('Unrequested entry in combined USB payload.');
const workers = entries.filter(name => name.endsWith('.cjs'));
if (workers.length !== 32||!workers.includes('drivekey-hinkal-proof-worker.cjs')||!workers.includes('drivekey-hinkal-proof-preparation-key-worker.cjs')||!workers.includes('drivekey-hinkal-owned-self-public-parser.cjs')) throw Error('Unexpected combined USB worker count.');
for(const profile of ['payment-1x2x2','withdrawal-1x2x1','swap-2x2x1'])for(const p of Object.values(originalPrivateProofFixedArtifacts(profile))){const bytes=readFileSync(join(root,'opt/drivekey/hinkal-prover',p.file));if(bytes.length!==p.bytes||createHash('sha256').update(bytes).digest('hex')!==p.sha256)throw Error('Offline proof payload differs.');}
for(const name of ['drivekey-hinkal-recipient-public-parser.cjs','drivekey-hinkal-recipient-key-worker.cjs'])if(!workers.includes(name))throw Error('USB receiving worker missing.');
for(const name of ['drivekey-lifi-public-parser.cjs','drivekey-lifi-key-worker.cjs'])if(!workers.includes(name))throw Error('LI.FI fixed worker missing.');
for (const scope of ['multi', 'rules', 'savings-action', 'husher', 'across-bridge', 'hinkal-pilot', 'bridge', 'modern-bridge']) {
  let refused = false; try {decodeCombinedUsbCommand(Buffer.from(JSON.stringify({scope, action: 'inspect'})));} catch {refused = true;}
  if (!refused) throw Error('Unrequested command was admitted.');
}
if (readFileSync(join(root, 'etc/drivekey-usb-profile'), 'utf8') !== USB_PROFILE + '\n') throw Error('Installed profile differs.');
const profile = JSON.parse(readFileSync(join(root, 'opt/drivekey/usb-profile.json'), 'utf8'));
if (JSON.stringify(profile.allowedScopes) !== JSON.stringify(USB_SCOPES)) throw Error('Scope manifest differs.');
async function verifyPublicMath(){
 // Supporting public vectors only, never provider/transaction admission. This
 // also detects a missing export in the upstream standalone browser bundle.
 if(globalThis.crypto!==webcrypto||typeof snarkjs?.curves?.getCurveFromName!=='function'||typeof snarkjs?.groth16?.verify!=='function')throw Error('Pinned native proof runtime unavailable.');
 const fixed=originalPrivateProofFixedArtifacts('swap-2x2x1'),vk=(file:string)=>JSON.parse(readFileSync(join(root,'opt/drivekey/hinkal-prover',file),'utf8')),globals=globalThis as typeof globalThis&{curve_bn128?:any};
 if(globals.curve_bn128)throw Error('Fresh proof runtime required.');const curve=await snarkjs.curves.getCurveFromName('bn128',{singleThread:true});globals.curve_bn128=curve;
 try{
  const main=vk(fixed.mainVerificationKey.file),commit=vk(fixed.commitmentVerificationKey.file),changed=[...proven.mainPublicSignals];changed[4]=(BigInt(changed[4])+1n).toString();
  if(curve.tm.singleThread!==true||(curve.tm.workers?.length??0)!==0||await snarkjs.groth16.verify(main,proven.mainPublicSignals,hinkalSolidityProofForVerification(proven.main))!==true||await snarkjs.groth16.verify(commit,proven.commitmentPublicSignals,hinkalSolidityProofForVerification(proven.commitment))!==true||await snarkjs.groth16.verify(main,changed,hinkalSolidityProofForVerification(proven.main))!==false)throw Error('Pinned public proof math check failed.');
 }finally{await curve.terminate();globals.curve_bn128=null;}
 console.log(JSON.stringify({pass:true,profile:USB_PROFILE,workers:workers.length,unsupportedDispatchRejected:true,publicVectorPairings:2,tamperedSignalRejected:true,transactionQualified:false,imageBuilt:false,fundingReady:false}));
}
verifyPublicMath().catch(()=>{process.stderr.write('USB payload/proof runtime check failed.');process.exitCode=1;});
