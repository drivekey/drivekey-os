import {inspectHinkalPreparedEnvelope} from './hinkal-prepared-witness';
/** The packaged circuits admit 1x2x2 payments and 2x2x1 swaps. A valid provider
 * attestation cannot expand those dimensions or add destination-token inputs. */
export function inspectHinkalSupportedEnvelope(kind:'payment'|'swap',args:Parameters<typeof inspectHinkalPreparedEnvelope>[0]){
 const prepared=inspectHinkalPreparedEnvelope(args),p=prepared.response,tokens=kind==='payment'?1:2;
 const shape=(rows:readonly(readonly unknown[])[],columns:number)=>rows.length===tokens&&rows.every(row=>row.length===columns);
 if(![p.inAmounts,p.inH0Ax,p.inH0Ay,p.inTimeStamps].every(rows=>shape(rows,2))||
  ![p.outAmounts,p.outNoteH0Ax,p.outNoteH0Ay].every(rows=>shape(rows,1))||!shape(p.encryptedOutputs,kind==='payment'?2:1)||
  kind==='swap'&&(p.inAmounts[1].some(n=>n!=='0')||p.outAmounts[1][0]!=='0'))throw Error('Payment/swap witness differs from the fixed 1x2x2 / 2x2x1 circuits');
 return prepared;
}
