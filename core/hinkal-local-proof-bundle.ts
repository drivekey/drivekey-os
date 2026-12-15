import {z} from 'zod';
import {ZeroAddress} from 'ethers';
import {HINKAL_FIELD} from './hinkal-evm-commitments';
import {expectedHinkalJoblessPublicSignals,hinkalProofDimensions,hinkalProofPublicSignalCount,type HinkalJoblessCapsule} from './hinkal-jobless-proof';
import {deriveHinkalOwnedNote} from './hinkal-note-crypto';
import {prepareOwnedSelfHinkalPayment,ownedSelfHinkalPaymentFingerprint} from './hinkal-owned-self-payment';
import {prepareOwnedSelfHinkalWithdrawal} from './hinkal-owned-self-withdrawal';
import {prepareOwnedSelfHinkalSwap} from './hinkal-owned-self-swap';
import {qualificationDigest} from './qualification-budget';
import type {HinkalDepositFork} from './hinkal-deposit-audience';
const scalar=z.string().regex(/^(?:0x[0-9a-fA-F]+|[0-9]+)$/).refine(s=>BigInt(s)<2n**256n);
const pair=z.tuple([scalar,scalar]);
export const solidityProofSchema=z.object({a:pair,b:z.tuple([pair,pair]),c:pair}).strict();
export type SolidityProof=z.infer<typeof solidityProofSchema>;
/** snarkjs Solidity export reverses each Fq2 coordinate pair. Recovery must
 * reverse it back before independent pairing verification of retained media. */
export function hinkalSolidityProofForVerification(input:unknown){
 const p=solidityProofSchema.parse(input);
 return{pi_a:[p.a[0],p.a[1],'1'],pi_b:[[p.b[0][1],p.b[0][0]],[p.b[1][1],p.b[1][0]],['1','0']],pi_c:[p.c[0],p.c[1],'1'],protocol:'groth16',curve:'bn128'};
}
export type HinkalLocalProofBundle={kind:'drivekey-hinkal-local-proof';version:1;fingerprint:string;generatedAtMs:number;
  main:SolidityProof;mainPublicSignals:string[];commitment:SolidityProof;commitmentPublicSignals:string[];
  payload:Record<string,any>};
export async function hinkalCommitmentProofInput(capsule:HinkalJoblessCapsule){
  const w=capsule.witness,p=capsule.publicPreimage,commitments=w.erc20TokenAddresses.map(()=>['0','0']);
  for(let t=0;t<w.erc20TokenAddresses.length;t++)for(let i=0;i<2;i++)if(BigInt(w.inAmounts[t][i])>0n)
    commitments[t][i]=(await deriveHinkalOwnedNote({amount:w.inAmounts[t][i],token:p.erc20TokenAddresses[t],timestamp:w.inTimeStamps[t][i],
      H0:[w.inH0Ax[t][i],w.inH0Ay[t][i]]},BigInt(w.nullifyingPrivateKey),w.spendingPublicKey)).commitment;
  const input={nullifyingPrivateKey:w.nullifyingPrivateKey,spendingPublicKey:w.spendingPublicKey,erc20TokenAddresses:w.erc20TokenAddresses,
    inAmounts:w.inAmounts,inH0Ax:w.inH0Ax,inH0Ay:w.inH0Ay,inTimeStamps:w.inTimeStamps,inCommitments:commitments,inNullifiers:w.inNullifiers};
  // Public order declared by CommitmentCalculator: tokens, commitments, nullifiers.
  return {input,commitments,expectedPublicSignals:[...w.erc20TokenAddresses,...commitments.flat(),...w.inNullifiers.flat()]};
}
export type HinkalLocalProofBundleInput={capsule:HinkalJoblessCapsule;rootIndex:string;fingerprint:string;
 main:SolidityProof;mainPublicSignals:string[];commitment:SolidityProof;commitmentPublicSignals:string[];nowMs?:number};
export async function buildHinkalLocalProofBundle(input:HinkalLocalProofBundleInput){
 if(input.capsule.calldataPreimage.originalSender!==ZeroAddress)throw Error('Canonical relay bundle cannot encode an owned Self sender.');
 return assembleHinkalLocalProofBundle(input,ZeroAddress);
}
export type OwnedSelfHinkalLocalProofBundle=Omit<HinkalLocalProofBundle,'kind'>&{kind:'drivekey-owned-self-hinkal-local-proof';fork:HinkalDepositFork};
/** Disjoint data-only codec: no canonical provider/Original proof admission. */
export async function buildOwnedSelfHinkalLocalProofBundle(input:HinkalLocalProofBundleInput&{request:unknown;construction:unknown}):Promise<OwnedSelfHinkalLocalProofBundle>{
 const w=input.capsule.witness,prepared=await prepareOwnedSelfHinkalPayment(input.request,input.construction,BigInt(w.nullifyingPrivateKey),w.spendingPublicKey,input.nowMs??Date.now());
 if(qualificationDigest(prepared.capsule)!==qualificationDigest(input.capsule)||input.rootIndex!==prepared.rootIndex||input.fingerprint!==ownedSelfHinkalPaymentFingerprint(prepared.request))throw Error('Exact owned Self request, statement and fingerprint required.');
 const bundle=await assembleHinkalLocalProofBundle(input,prepared.request.owner);
 return {...bundle,kind:'drivekey-owned-self-hinkal-local-proof',fork:prepared.request.fork};
}
export async function buildOwnedSelfHinkalWithdrawalProofBundle(input:HinkalLocalProofBundleInput&{request:unknown;construction:unknown}){
 const witness=input.capsule.witness;
 const prepared=await prepareOwnedSelfHinkalWithdrawal(input.request,input.construction,BigInt(witness.nullifyingPrivateKey),witness.spendingPublicKey,input.nowMs??Date.now());
 if(qualificationDigest(prepared.capsule)!==qualificationDigest(input.capsule)||
    input.rootIndex!==prepared.rootIndex||input.fingerprint!==prepared.fingerprint) {
  throw Error('Exact Self withdrawal request, statement and fingerprint required.');
 }
 const bundle=await assembleHinkalLocalProofBundle(input,prepared.request.owner);
 return {...bundle,kind:'drivekey-owned-self-hinkal-withdrawal-local-proof' as const,fork:prepared.request.fork};
}
export async function buildOwnedSelfHinkalSwapProofBundle(input:HinkalLocalProofBundleInput&{request:unknown;construction:unknown}){
 const witness=input.capsule.witness;
 const prepared=await prepareOwnedSelfHinkalSwap(input.request,input.construction,BigInt(witness.nullifyingPrivateKey),witness.spendingPublicKey,input.nowMs??Date.now());
 if(qualificationDigest(prepared.capsule)!==qualificationDigest(input.capsule)||
    input.rootIndex!==prepared.rootIndex||input.fingerprint!==prepared.fingerprint)
  throw Error('Exact Self swap request, statement and fingerprint required.');
 const bundle=await assembleHinkalLocalProofBundle(input,prepared.request.owner);
 return {...bundle,kind:'drivekey-owned-self-hinkal-swap-local-proof' as const,fork:prepared.request.fork};
}
async function assembleHinkalLocalProofBundle(input:HinkalLocalProofBundleInput,originalSender:string){
  const now=input.nowMs??Date.now(),{capsule}=input,w=capsule.witness,p=capsule.publicPreimage,c=capsule.calldataPreimage;
  const expected=await expectedHinkalJoblessPublicSignals(capsule,now),commit=await hinkalCommitmentProofInput(capsule);
  const same=(a:string[],b:string[])=>a.length===b.length&&a.every((v,i)=>BigInt(v)===BigInt(b[i]));
  if(!same(expected,input.mainPublicSignals)||!same(commit.expectedPublicSignals,input.commitmentPublicSignals))throw Error('Local proof public signals differ from the offline-approved transaction');
  const main=solidityProofSchema.parse(input.main),commitment=solidityProofSchema.parse(input.commitment);
  const circomData={rootHashHinkal:p.rootHashHinkal,rootHashHinkalIndex:input.rootIndex,erc20TokenAddresses:p.erc20TokenAddresses,
    amountChanges:w.amountChanges.map(x=>BigInt(x)>HINKAL_FIELD/2n?(BigInt(x)-HINKAL_FIELD).toString():x),inputNullifiers:w.inNullifiers,outCommitments:w.outCommitments,
    encryptedOutputs:c.encryptedOutputs,onChainEncryptedOutput:c.onChainEncryptedOutput,onChainCreation:c.onChainCreation,slippageValues:c.slippageValues,
    feeStructure:{feeToken:c.fee.token,flatFee:c.fee.flat,variableRate:c.fee.variableRate},
    stealthAddressStructure:{H0x:w.H0Ax,H0y:w.H0Ay,H1x:p.outH1Ax,H1y:p.outH1Ay,stealthAddress:expected[2]},
    timeStamp:w.outTimeStamp,calldataHash:p.calldataHash,emporiumMessage:p.message,publicSignalCount:hinkalProofPublicSignalCount(w),relay:c.relay,
    externalActionData:{externalAddress:c.externalAddress,externalActionId:c.externalActionId,externalActionMetadata:c.externalActionMetadata},
    hookData:{preHookContract:ZeroAddress,postHookContract:ZeroAddress,preHookMetadata:'0x00',postHookMetadata:'0x00'},originalSender,extraData:'0x'};
  const payload={chainId:1,...main,dimData:hinkalProofDimensions(w),circomData,
    commitmentValidationData:{tokenAddresses:p.erc20TokenAddresses,inAmounts:w.inAmounts,inTimeStamps:w.inTimeStamps,inCommitments:commit.commitments,inNullifiers:w.inNullifiers,proof:commitment}};
  if(/nullifyingPrivateKey|spendingPrivateKey|jobId|seedPhrase/.test(JSON.stringify(payload)))throw Error('Private key or job ID in local proof output');
  return {kind:'drivekey-hinkal-local-proof' as const,version:1 as const,fingerprint:input.fingerprint,generatedAtMs:now,
    main,mainPublicSignals:input.mainPublicSignals,commitment,commitmentPublicSignals:input.commitmentPublicSignals,payload};
}
