// Public, immutable circuit identities only. A descriptor is not authority.
export type OriginalPrivateProofProfile='payment-1x2x2'|'withdrawal-1x2x1'|'swap-2x2x1';
export const ORIGINAL_PRIVATE_PROOF_ARTIFACT_LIMITS=Object.freeze({worker:8388608,total:67108864,prompt:32768});
export const ORIGINAL_PRIVATE_SWAP_PROOF_ARTIFACT_LIMITS=Object.freeze({worker:8388608,artifacts:83886080,total:92274688,prompt:32768});
export function originalPrivateProofArtifactLimits(profile:OriginalPrivateProofProfile){
 if(profile==='swap-2x2x1')return Object.freeze({workerBytes:8388608,artifactSetBytes:83886080,combinedBytes:92274688,promptBytes:32768});
 if(profile==='payment-1x2x2'||profile==='withdrawal-1x2x1')return Object.freeze({workerBytes:8388608,artifactSetBytes:67108864,combinedBytes:67108864,promptBytes:32768});
 throw Error('Exact finite private proof profile required.');
}
export function originalPrivateProofArtifactSetLimit(profile:OriginalPrivateProofProfile){return originalPrivateProofArtifactLimits(profile).artifactSetBytes;}
export function originalPrivateProofCombinedArtifactLimit(profile:OriginalPrivateProofProfile){return originalPrivateProofArtifactLimits(profile).combinedBytes;}
export const ORIGINAL_PRIVATE_PROOF_GENERATION_WORKER='qualification-hinkal-private-proof-generation-worker.cjs';
export const ORIGINAL_PRIVATE_PROOF_GENERATION_PROMPT='qualification-hinkal-private-proof-generation-prompt.ps1';
const fixed=(file:string,bytes:number,sha256:string)=>Object.freeze({file,bytes,sha256});
const commitmentWasm=fixed('commitmentCalculator1x2-4.wasm',3432094,'403a2687c1bfa13cef26f2d4ec7e6a73bcf60a5559ebd763cb6eb0117588c0f1');
const commitmentZkey=fixed('commitmentCalculator1x2_final-4.zkey',7739994,'207b0f79afba4dae711b4c2b52cb9f562f6296f41a6981415f92b025c1d161b5');
const commitmentVerificationKey=fixed('payment-commitment-verification-key.json',3942,'bc4dab5a5cb9c45354cb6c75ab0ccea5edea6012725e71fae7e802c8aea1f8b2');
const payment=Object.freeze({
 mainWasm:fixed('mainEVMCircuit1x2x2-4.wasm',4672362,'dc9af07b1b3744b98a0d3e025b9e04a85926e4713fb3f9e4c18abea8d351db26'),
 mainZkey:fixed('mainEVMCircuit1x2x2_final-4.zkey',36551894,'932a2891f099fd0123a1b03516fa1fab33ca7f8add5a5bcaf5da870f43f6b8a7'),
 mainVerificationKey:fixed('payment-main-verification-key.json',6097,'1c9c8bd70d64ec4edf4086dbf6269c3d2e543bfe70369a53dcc001772b2c4bcb'),
 commitmentWasm,commitmentZkey,commitmentVerificationKey,
});
const withdrawal=Object.freeze({
 mainWasm:fixed('mainEVMCircuit1x2x1-4.wasm',4668990,'a117a4ffc44802f18e492bfa843908414dcbcdf0f42c506e869c246e92aba4a8'),
 mainZkey:fixed('mainEVMCircuit1x2x1_final-4.zkey',36057346,'5550d8acd38164bbd58471d0347b1c94c9c763bfc598475e4e041ec91ec002e5'),
 mainVerificationKey:fixed('withdrawal-main-verification-key.json',5900,'6f5e4a08f934dc24644397b2ef8ed70efafd23f3480a3aa00cc75730f7396d06'),
 commitmentWasm,commitmentZkey,commitmentVerificationKey,
});
export type OriginalPrivateProofArtifactRole=keyof typeof payment;
const swap=Object.freeze({
 mainWasm:fixed('mainEVMCircuit2x2x1-4.wasm',4865281,'7342a7443ecc59e4bc34590cd2050c27adbc1f5d22c4daf24c02a9b5fff2c423'),
 mainZkey:fixed('mainEVMCircuit2x2x1_final-4.zkey',54680110,'20eabb99f800572cf68a21ca95375bba4d6c051aeeeadfd834a32e1c28109872'),
 mainVerificationKey:fixed('main-verification-key.json',5721,'5d5e513273ed55cda2351a68ba9315ffc7f9e49536d0c2292a2c6cbd9210a8d0'),
 commitmentWasm:fixed('commitmentCalculator2x2-4.wasm',3497808,'c3802fc7f602da265a3985549127b5354183ae94119241e051c1ad846df5c71a'),
 commitmentZkey:fixed('commitmentCalculator2x2_final-4.zkey',15477382,'7ff07b5ba5f34eff8e88e0ec621199ab2bf828adc365970aa0ad9348f2608b7d'),
 commitmentVerificationKey:fixed('commitment-verification-key.json',4080,'b1d62c65149623815d24204f12c2e352c317230aebb71e8abb8774b2716a892c'),
});
export function originalPrivateProofFixedArtifacts(profile:unknown){
 if(profile==='payment-1x2x2')return payment;
 if(profile==='withdrawal-1x2x1')return withdrawal;
 if(profile==='swap-2x2x1')return swap;
 throw Error('Exact finite private proof profile required.');
}
