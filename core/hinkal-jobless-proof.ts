import {z} from 'zod';
import {keccak256,toUtf8Bytes} from 'ethers';
import {getHinkalCrypto} from './hinkal-crypto-runtime';
import {HINKAL_FIELD,computeHinkalEvmSpendingHash,computeHinkalEvmCalldataHash,
  type HinkalEvmSpendingPreimage,type HinkalEvmCalldataPreimage} from './hinkal-evm-commitments';
import {deriveHinkalOwnedNote,deriveHinkalStealthH1,deriveHinkalRecipientCommitment} from './hinkal-note-crypto';

const field=z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(x=>BigInt(x)<HINKAL_FIELD);
const point=z.tuple([field,field]),row=z.array(field).length(2),outputs=z.array(field).min(1).max(2);
const paths=z.array(z.array(field).length(25)).length(2);
const sides=z.array(z.array(z.enum(['0','1'])).length(25)).length(2);
// Closed circuit inventory: ETH/USDC swap 2x2x1, private payment 1x2x2, withdrawal 1x2x1.
// Dimensions select pinned prover artifacts; arbitrary circuit sizes are refused.
// No job ID, login signature, mnemonic, seed or spending private key exists here.
export const hinkalJoblessWitnessSchema=z.object({rootHashHinkal:field,spendingPublicKey:point,
  nullifyingPrivateKey:field.refine(x=>BigInt(x)>0n&&BigInt(x)<2n**250n),
  erc20TokenAddresses:z.array(field).min(1).max(2),amountChanges:z.array(field).min(1).max(2),
  inAmounts:z.array(row).min(1).max(2),inH0Ax:z.array(row).min(1).max(2),inH0Ay:z.array(row).min(1).max(2),
  inTimeStamps:z.array(row).min(1).max(2),inNullifiers:z.array(row).min(1).max(2),
  inCommitmentSiblings:z.array(paths).min(1).max(2),inCommitmentSiblingSides:z.array(sides).min(1).max(2),
  outAmounts:z.array(outputs).min(1).max(2),outTimeStamp:field,outPublicKeys:z.array(outputs).min(1).max(2),
  outCommitments:z.array(outputs).min(1).max(2),calldataHash:field,messageSeed:field,H0Ax:field,H0Ay:field,signedMessageHash:field}).strict().superRefine((w,ctx)=>{
  const tokens=w.erc20TokenAddresses.length,outputs=w.outAmounts[0]?.length;
  if(tokens===2&&outputs!==1||tokens===1&&outputs!==1&&outputs!==2)ctx.addIssue({code:'custom',message:'Unsupported Hinkal output circuit dimensions'});
  for(const key of ['amountChanges','inAmounts','inH0Ax','inH0Ay','inTimeStamps','inNullifiers','inCommitmentSiblings','inCommitmentSiblingSides','outAmounts','outPublicKeys','outCommitments'] as const)
    if(w[key].length!==tokens)ctx.addIssue({code:'custom',message:'Unsupported Hinkal circuit dimensions',path:[key]});
  for(const key of ['outAmounts','outPublicKeys','outCommitments'] as const)
    if(w[key].some(row=>row.length!==outputs))ctx.addIssue({code:'custom',message:'Unsupported Hinkal output dimensions',path:[key]});
});
export type HinkalJoblessWitness=z.infer<typeof hinkalJoblessWitnessSchema>;
export function hinkalProofDimensions(w:HinkalJoblessWitness){
  const parsed=hinkalJoblessWitnessSchema.parse(w),tokens=parsed.erc20TokenAddresses.length;
  return {tokenNumber:tokens,nullifierAmount:2,outputAmount:parsed.outAmounts[0].length};
}
export function hinkalProofPublicSignalCount(w:HinkalJoblessWitness){const d=hinkalProofDimensions(w);return 10+2*d.tokenNumber+d.tokenNumber*d.nullifierAmount+d.tokenNumber*d.outputAmount;}
export function hinkalProofCircuit(w:HinkalJoblessWitness){const d=hinkalProofDimensions(w);return d.tokenNumber===2?'swap-2x2x1':d.outputAmount===2?'payment-1x2x2':'withdrawal-1x2x1';}
export type HinkalJoblessCapsule={kind:'hinkal-jobless-proof-capsule';version:1;createdAtMs:number;expiresAtMs:number;
  witness:HinkalJoblessWitness;publicPreimage:HinkalEvmSpendingPreimage;calldataPreimage:HinkalEvmCalldataPreimage};
const signatureSchema=z.object({kind:z.literal('hinkal-jobless-signature'),version:z.literal(1),
  requestFingerprint:z.string().regex(/^0x[0-9a-f]{64}$/),signedMessageHash:field,spendingPublicKey:point,
  eddsaSignature:z.object({R8:point,S:field}).strict()}).strict();
export type HinkalJoblessSignature=z.infer<typeof signatureSchema>;
function canonical(value:unknown):string {
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&typeof value==='object')return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b))
    .map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  return JSON.stringify(value);
}
const same=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
export function createHinkalJoblessReview(capsule:HinkalJoblessCapsule,nowMs=Date.now()) {
  if(Object.keys(capsule).sort().join(',')!=='calldataPreimage,createdAtMs,expiresAtMs,kind,publicPreimage,version,witness')
    throw Error('Unexpected jobless capsule fields');
  if(capsule.kind!=='hinkal-jobless-proof-capsule'||capsule.version!==1||!Number.isSafeInteger(nowMs)||
    !Number.isSafeInteger(capsule.createdAtMs)||!Number.isSafeInteger(capsule.expiresAtMs)||
    nowMs<capsule.createdAtMs||nowMs>=capsule.expiresAtMs||capsule.expiresAtMs-capsule.createdAtMs>600000)
    throw Error('Jobless approval expired or has an invalid clock');
  const w=hinkalJoblessWitnessSchema.parse(capsule.witness),p=capsule.publicPreimage,c=capsule.calldataPreimage;
  const hash=computeHinkalEvmSpendingHash(p).toString(),calldata=computeHinkalEvmCalldataHash(c).toString();
  if(p.chainId!==1||c.message!==p.message||c.publicSignalCount!==hinkalProofPublicSignalCount(w)||w.signedMessageHash!==hash||p.calldataHash!==calldata||w.calldataHash!==calldata||
    w.rootHashHinkal!==p.rootHashHinkal||w.outTimeStamp!==p.outTimeStamp||w.H0Ax!==p.H0Ax||w.H0Ay!==p.H0Ay||
    !same(w.inNullifiers,p.inNullifiers)||!same(w.outCommitments,p.outCommitments)||!same(w.amountChanges,p.amountChanges)||
    !same(w.erc20TokenAddresses,p.erc20TokenAddresses.map(a=>BigInt(a).toString())))throw Error('Jobless public transaction changed');
  // Strip the viewing witness from the USB signing request.
  return {kind:'hinkal-jobless-review' as const,version:1 as const,chainId:1 as const,createdAtMs:capsule.createdAtMs,
    expiresAtMs:capsule.expiresAtMs,spendingPublicKey:w.spendingPublicKey,signedMessageHash:hash,
    publicPreimage:structuredClone(p),calldataPreimage:structuredClone(c)};
}
export function hinkalJoblessReviewFingerprint(review:ReturnType<typeof createHinkalJoblessReview>) {
  return keccak256(toUtf8Bytes(canonical(['DriveKey durable Hinkal proof review v1',review])));
}
/** Uses the exact compressed Merkle calculation in the published circuit:
 * intermediate hashes continue at zero siblings; only nonzero siblings update
 * the root selected for comparison. This is not an Ethereum MPT proof.
 */
export async function checkHinkalJoblessWitness(capsule:HinkalJoblessCapsule,nowMs=Date.now()) {
  const review=createHinkalJoblessReview(capsule,nowMs),w=hinkalJoblessWitnessSchema.parse(capsule.witness);
  const crypto=await getHinkalCrypto(),view=BigInt(w.nullifyingPrivateKey),p=capsule.publicPreimage;
  const H1=await deriveHinkalStealthH1([w.H0Ax,w.H0Ay],view);
  if(!same(H1,[p.outH1Ax,p.outH1Ay])||crypto.hash(BigInt(w.messageSeed)).toString()!==p.message)
    throw Error('Jobless stealth ownership or message changed');
  for(let t=0;t<w.erc20TokenAddresses.length;t++){
    let inputs=0n,outputsTotal=0n;
    for(let i=0;i<2;i++){
      const H0:[bigint,bigint]=[BigInt(w.inH0Ax[t][i]),BigInt(w.inH0Ay[t][i])];
      if(!crypto.jub.inSubgroup(H0)||(H0[0]===0n&&H0[1]===1n))throw Error('Invalid jobless padding or input point');
      const amount=BigInt(w.inAmounts[t][i]);inputs+=amount;
      if(!amount){if(w.inNullifiers[t][i]!=='0')throw Error('Invalid padding nullifier');continue;}
      const own=await deriveHinkalOwnedNote({amount:amount.toString(),token:p.erc20TokenAddresses[t],
        timestamp:w.inTimeStamps[t][i],H0:[w.inH0Ax[t][i],w.inH0Ay[t][i]]},view,w.spendingPublicKey);
      if(own.nullifier!==w.inNullifiers[t][i])throw Error('Jobless input nullifier changed');
      let current=BigInt(own.commitment),root=current;
      for(let d=0;d<25;d++){
        const sibling=BigInt(w.inCommitmentSiblings[t][i][d]),side=w.inCommitmentSiblingSides[t][i][d];
        current=side==='0'?crypto.hash(current,sibling):crypto.hash(sibling,current);
        if(sibling!==0n)root=current;
      }
      if(root.toString()!==w.rootHashHinkal)throw Error('Jobless Merkle root mismatch');
    }
    for(let o=0;o<w.outAmounts[t].length;o++){
      const amount=BigInt(w.outAmounts[t][o]);outputsTotal+=amount;
      const commitment=amount===0n?'0':await deriveHinkalRecipientCommitment({amount:amount.toString(),token:p.erc20TokenAddresses[t],
        timestamp:w.outTimeStamp,stealthAddress:w.outPublicKeys[t][o]});
      if(commitment!==w.outCommitments[t][o])throw Error('Jobless output commitment mismatch');
    }
    if((inputs+BigInt(w.amountChanges[t]))%HINKAL_FIELD!==outputsTotal)throw Error('Jobless value conservation mismatch');
  }
  return review;
}
/** No provider job lookup or signing key is required after the USB return. */
export async function attachHinkalJoblessSignature(capsule:HinkalJoblessCapsule,input:unknown,nowMs=Date.now()) {
  const review=await checkHinkalJoblessWitness(capsule,nowMs),response=signatureSchema.parse(input),w=capsule.witness;
  if(response.requestFingerprint!==hinkalJoblessReviewFingerprint(review)||response.signedMessageHash!==review.signedMessageHash||
    !same(response.spendingPublicKey,w.spendingPublicKey))throw Error('Jobless signature belongs to another review');
  const signature={R8:response.eddsaSignature.R8.map(BigInt) as [bigint,bigint],S:BigInt(response.eddsaSignature.S)};
  if(!(await getHinkalCrypto()).verify(BigInt(review.signedMessageHash),signature,w.spendingPublicKey.map(BigInt) as [bigint,bigint]))
    throw Error('Invalid offline jobless signature');
  return {...hinkalJoblessWitnessSchema.parse(w),eddsaSignature:[...response.eddsaSignature.R8,response.eddsaSignature.S]};
}
/** Exact order used by the deployed CircomDataBuilder.formBasicInput. */
export async function expectedHinkalJoblessPublicSignals(capsule:HinkalJoblessCapsule,nowMs=Date.now()){
  await checkHinkalJoblessWitness(capsule,nowMs);const w=capsule.witness,p=capsule.publicPreimage;
  const own=await deriveHinkalOwnedNote({amount:'1',token:p.erc20TokenAddresses[0],timestamp:w.outTimeStamp,H0:[w.H0Ax,w.H0Ay]},
    BigInt(w.nullifyingPrivateKey),w.spendingPublicKey);
  return [p.outH1Ax,p.outH1Ay,own.stealthAddress,p.message,p.rootHashHinkal,w.signedMessageHash,
    ...w.erc20TokenAddresses,...w.amountChanges,...w.inNullifiers.flat(),w.outTimeStamp,...w.outCommitments.flat(),w.calldataHash,w.H0Ax,w.H0Ay];
}
