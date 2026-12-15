import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
// Saved official verifiers-v4 files; these pins never come from a request or manifest.
export const artifactPins=Object.freeze({
  'mainEVMCircuit2x2x1-4.wasm':'7342a7443ecc59e4bc34590cd2050c27adbc1f5d22c4daf24c02a9b5fff2c423',
  'mainEVMCircuit2x2x1_final-4.zkey':'20eabb99f800572cf68a21ca95375bba4d6c051aeeeadfd834a32e1c28109872',
  'commitmentCalculator2x2-4.wasm':'c3802fc7f602da265a3985549127b5354183ae94119241e051c1ad846df5c71a',
  'commitmentCalculator2x2_final-4.zkey':'7ff07b5ba5f34eff8e88e0ec621199ab2bf828adc365970aa0ad9348f2608b7d',
  'main-verification-key.json':'5d5e513273ed55cda2351a68ba9315ffc7f9e49536d0c2292a2c6cbd9210a8d0',
  'commitment-verification-key.json':'b1d62c65149623815d24204f12c2e352c317230aebb71e8abb8774b2716a892c',
  'mainEVMCircuit1x2x2-4.wasm':'dc9af07b1b3744b98a0d3e025b9e04a85926e4713fb3f9e4c18abea8d351db26',
  'mainEVMCircuit1x2x2_final-4.zkey':'932a2891f099fd0123a1b03516fa1fab33ca7f8add5a5bcaf5da870f43f6b8a7',
  'commitmentCalculator1x2-4.wasm':'403a2687c1bfa13cef26f2d4ec7e6a73bcf60a5559ebd763cb6eb0117588c0f1',
  'commitmentCalculator1x2_final-4.zkey':'207b0f79afba4dae711b4c2b52cb9f562f6296f41a6981415f92b025c1d161b5',
  'payment-main-verification-key.json':'1c9c8bd70d64ec4edf4086dbf6269c3d2e543bfe70369a53dcc001772b2c4bcb',
  'payment-commitment-verification-key.json':'bc4dab5a5cb9c45354cb6c75ab0ccea5edea6012725e71fae7e802c8aea1f8b2',
  'mainEVMCircuit1x2x1-4.wasm':'a117a4ffc44802f18e492bfa843908414dcbcdf0f42c506e869c246e92aba4a8',
  'mainEVMCircuit1x2x1_final-4.zkey':'5550d8acd38164bbd58471d0347b1c94c9c763bfc598475e4e041ec91ec002e5',
  'withdrawal-main-verification-key.json':'6f5e4a08f934dc24644397b2ef8ed70efafd23f3480a3aa00cc75730f7396d06',
});
export const snarkjsPin='3f61bbd9ac0a10173902eaef65b510fa4e9a2c057f759c7f18a6d0446b20fd06';
export const verificationKeys=Object.freeze([
  ['main-verification-key.json','mainEVMCircuit2x2x1_final-4.zkey',20,false],
  ['commitment-verification-key.json','commitmentCalculator2x2_final-4.zkey',10,false],
  ['payment-main-verification-key.json','mainEVMCircuit1x2x2_final-4.zkey',16,true],
  ['payment-commitment-verification-key.json','commitmentCalculator1x2_final-4.zkey',5,true],
  ['withdrawal-main-verification-key.json','mainEVMCircuit1x2x1_final-4.zkey',15,true],
]);
export function verifyLocalProverAssets(directory,templateFile){
  const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8'));
  if(manifest.version!==1||manifest.snarkjs!=='0.7.6')throw Error('Unsupported prover manifest');
  for(const [name,pin] of Object.entries({...artifactPins,'snarkjs.min.js':snarkjsPin})){
    const bytes=fs.readFileSync(path.join(directory,name)),saved=manifest.files[name];
    if(sha256(bytes)!==pin||saved?.sha256!==pin||saved?.bytes!==bytes.length)throw Error('Pinned prover artifact differs: '+name);
  }
  for(const [name,saved] of Object.entries(manifest.files)){
    if(path.basename(name)!==name)throw Error('Invalid prover manifest path');
    const bytes=fs.readFileSync(path.join(directory,name));
    if(sha256(bytes)!==saved.sha256||bytes.length!==saved.bytes)throw Error('Prover manifest differs: '+name);
  }
  const template=fs.readFileSync(templateFile,'utf8');
  if((template.match(/__ARTIFACT_PINS__/g)||[]).length!==1||fs.readFileSync(path.join(directory,'proof-worker.js'),'utf8')!==template.replace('__ARTIFACT_PINS__',JSON.stringify(artifactPins)))throw Error('Prover worker differs from its closed-circuit template');
  for(const [name,,nPublic]of verificationKeys)if(JSON.parse(fs.readFileSync(path.join(directory,name),'utf8')).nPublic!==nPublic)throw Error('Wrong verification key dimensions');
  return {files:Object.keys(manifest.files).length,workerSha256:manifest.files['proof-worker.js'].sha256};
}
