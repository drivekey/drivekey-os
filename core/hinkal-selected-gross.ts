import {formatUnits} from 'ethers';
import {z} from 'zod';
/** Data only. The genuine host independently derives this ceiling from its
 * fixed template/exposure. Imported fields never issue financial authority. */
export const hinkalGrossInputUnitsSchema=z.string().regex(/^[1-9][0-9]{0,38}$/);
export type HinkalGrossIntent={version:1}|{version:2;maximumGrossSelectedInputUnits:string};
/** Call only after the provider attestation and exact asset/shape checks. The
 * key review repeats this after owned-input/change/witness authentication. */
export function inspectHinkalSelectedGross(prepared:{inAmounts:string[][];outAmounts:string[][]},inputRow:number,inputUsed:bigint,intent:HinkalGrossIntent){
  if(intent.version!==1&&intent.version!==2)throw Error('Known gross review request version required.');
  if(!Number.isInteger(inputRow)||inputRow<0||!prepared.inAmounts[inputRow]?.length||!prepared.outAmounts[inputRow]?.length)
    throw Error('Exact selected input asset row required.');
  const amount=(x:string)=>{if(!/^(0|[1-9][0-9]{0,77})$/.test(x))throw Error('Canonical nonnegative selected-note amounts required.');return BigInt(x);};
  const selectedGross=prepared.inAmounts[inputRow].reduce((n,x)=>n+amount(x),0n),ownChange=prepared.outAmounts[inputRow].reduce((n,x)=>n+amount(x),0n);
  if(inputUsed<=0n||ownChange<0n||selectedGross<=0n||selectedGross-ownChange!==inputUsed)
    throw Error('Selected inputs, change and action input do not balance.');
  const maximum=intent.version===2?hinkalGrossInputUnitsSchema.parse(intent.maximumGrossSelectedInputUnits):null;
  if(maximum!==null&&selectedGross>BigInt(maximum))throw Error('Selected notes exceed the approved gross input ceiling.');
  return{selectedGross,ownChange,inputUsed,maximumGrossSelectedInputUnits:maximum,selectedGrossCapEnforced:intent.version===2};
}
export function hinkalSelectedGrossReview(value:ReturnType<typeof inspectHinkalSelectedGross>,version:1|2,decimals:number,asset:'ETH'|'USDC'){
  const amount=(n:bigint|string)=>formatUnits(n,decimals)+' '+asset;
  return{requestVersion:version,grossInputAsset:asset,selectedGrossInput:amount(value.selectedGross),selectedGrossInputUnits:value.selectedGross.toString(),
    ownChange:amount(value.ownChange),ownChangeUnits:value.ownChange.toString(),netReduction:amount(value.inputUsed),netReductionUnits:value.inputUsed.toString(),
    maximumGrossSelectedInput:value.maximumGrossSelectedInputUnits===null?'Not present (legacy v1)':amount(value.maximumGrossSelectedInputUnits),
    maximumGrossSelectedInputUnits:value.maximumGrossSelectedInputUnits,selectedGrossCapEnforced:value.selectedGrossCapEnforced,
    grossReview:version===2?'Selected-note ceiling enforced':'Legacy v1: no selected-note ceiling'};
}
/** Pure overlap predicate only. IDs must be derived from verified nonpadding
 * commitments/nullifiers by the genuine source producer, never caller labels. */
export function assertDisjointHinkalInputLiabilities(selected:readonly string[],histories:readonly (readonly string[])[]){
 const exact=(rows:readonly string[])=>{if(!Array.isArray(rows)||rows.length<2||rows.length>8||rows.length%2||new Set(rows).size!==rows.length||rows.some(v=>typeof v!=='string'||!/^[0-9a-f]{64}$/.test(v)))throw Error('Exact per-note input liabilities required; preserve the hold.');return rows;};
 const current=new Set(exact(selected));if(!Array.isArray(histories)||histories.length>4096)throw Error('Bounded complete prior input liabilities required.');
 for(const previous of histories)if(exact(previous).some(id=>current.has(id)))throw Error('Selected Hinkal input already belongs to another held or historical child.');
}
