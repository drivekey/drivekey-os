// Closed diagnostic vocabulary only. No child text, data or authority crosses
// this boundary. Exit codes are meaningful only for the fixed proof worker.
const phaseCodes=Object.freeze({'request-validation':51,'witness-validation':52,artifacts:53,curve:54,'main-proof':55,'commitment-proof':56,pairing:57,bundle:58});
export type HinkalSelfProofPhase=keyof typeof phaseCodes;
export class HinkalSelfProofPhaseError extends Error{
 constructor(readonly phase:HinkalSelfProofPhase){super('Offline Self proof rejected.');}
}
export function hinkalSelfProofFailureExitCode(error:unknown){
 return error instanceof HinkalSelfProofPhaseError&&Object.hasOwn(phaseCodes,error.phase)?phaseCodes[error.phase]:1;
}
export type PrivateProofFailureReason=HinkalSelfProofPhase|'timeout'|'cpu-limit'|'terminated'|'rejected';
export class PrivateHinkalProofFailure extends Error{
 readonly reason:PrivateProofFailureReason;
 constructor(code:number|null,signal:string|null,timedOut=false){
  super('Isolated private proof worker rejected the input or confinement failed.');
  this.reason=timedOut?'timeout':signal==='SIGXCPU'?'cpu-limit':signal?'terminated':(Object.entries(phaseCodes).find(([,value])=>value===code)?.[0] as HinkalSelfProofPhase|undefined)??'rejected';
 }
}
export function privateProofFailureLabel(reason:unknown):string|undefined{
 switch(reason){
  case 'request-validation':return 'request validation';case 'witness-validation':return 'witness validation';case 'artifacts':return 'fixed artifacts';case 'curve':return 'curve initialization';case 'main-proof':return 'main proof';case 'commitment-proof':return 'commitment proof';case 'pairing':return 'proof verification';case 'bundle':return 'result construction';case 'timeout':return 'time limit';case 'cpu-limit':return 'CPU limit';case 'terminated':return 'worker termination';case 'rejected':return 'worker rejection';default:return undefined;
 }
}
