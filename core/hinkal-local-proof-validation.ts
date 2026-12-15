import {z} from 'zod';
import {ZeroAddress} from 'ethers';
import {parseStrictPublicJson} from './strict-public-json';
import {parseHinkalLocalProofRequest,hinkalLocalProofFingerprint} from './hinkal-local-proof-request';
import {HINKAL_FIELD,computeHinkalEvmSpendingHash,computeHinkalEvmCalldataHash} from './hinkal-evm-commitments';
import {solidityProofSchema} from './hinkal-local-proof-bundle';
import {HINKAL_RELEASE_POLICY,type HinkalReleasePolicy} from './hinkal-release-policy';
import {inspectHinkalPreparedEnvelope} from './hinkal-prepared-witness';
import type {HinkalSubmissionRecord} from './hinkal-submission-journal';
import {parseHinkalOperationResponse,hinkalOperationPolicy} from './hinkal-operation';
import {inspectHinkalSelectedGross} from './hinkal-selected-gross';
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const keys=(a:object,list:string)=>Object.keys(a).sort().join(',')===list.split(',').sort().join(',');
export function validateHinkalLocalProofBundle(input:unknown,record:Pick<HinkalSubmissionRecord,'kind'|'requestText'|'responseText'>){
  if(!HINKAL_RELEASE_POLICY)throw Error('Local proof release unavailable');
  return validateHinkalLocalProofBundleWithPolicy(input,record,HINKAL_RELEASE_POLICY);
}
/** Alternate policy is an explicit synthetic test entry; production uses the
 * fixed wrapper above and never accepts policy from an uploaded package. */
export function validateHinkalLocalProofBundleWithPolicy(input:unknown,record:Pick<HinkalSubmissionRecord,'kind'|'requestText'|'responseText'>,policy:HinkalReleasePolicy){
  const bundle=z.object({kind:z.literal('drivekey-hinkal-local-proof'),version:z.literal(1),fingerprint:z.string(),generatedAtMs:z.number().safe().int(),
    main:solidityProofSchema,mainPublicSignals:z.array(z.string()).min(15).max(20),commitment:solidityProofSchema,commitmentPublicSignals:z.array(z.string()).min(5).max(10),payload:z.record(z.any())}).strict().parse(input);
  const request=parseHinkalLocalProofRequest(parseStrictPublicJson(record.requestText,28000));
  const payment=request.kind==='drivekey-hinkal-payment',withdrawal=request.kind==='drivekey-hinkal-withdrawal';
  const kind=payment?'payment':withdrawal?'withdrawal':'swap',response=parseHinkalOperationResponse(kind,parseStrictPublicJson(record.responseText,4096));
  const dimensions={tokenNumber:payment||withdrawal?1:2,nullifierAmount:2,outputAmount:payment?2:1},signals=payment?16:withdrawal?15:20,commitSignals=payment||withdrawal?5:10;
  const prepared=inspectHinkalPreparedEnvelope({expectedRequest:request.expectedRequest,envelope:request.envelope,acceptedEnclaveSigner:hinkalOperationPolicy(policy,kind).enclaveSigner}).response;
  if(record.kind!==kind||response.version!==request.version||response.fingerprint!==hinkalLocalProofFingerprint(request)||bundle.fingerprint!==hinkalLocalProofFingerprint(request)||bundle.generatedAtMs<request.intent.createdAtMs||bundle.generatedAtMs>=request.intent.expiresAtMs||bundle.generatedAtMs>Date.now())throw Error('Local proof belongs to another approval');
  inspectHinkalSelectedGross(prepared,0,-BigInt(request.expectedRequest.amountChanges[0]),request.intent);
  const payload=bundle.payload,d=payload.circomData,cv=payload.commitmentValidationData;
  if(!keys(payload,'chainId,a,b,c,dimData,circomData,commitmentValidationData')||payload.chainId!==1||!same(payload.dimData,dimensions)||bundle.mainPublicSignals.length!==signals||bundle.commitmentPublicSignals.length!==commitSignals||
    !same({a:payload.a,b:payload.b,c:payload.c},bundle.main)||!cv||!same(cv.proof,bundle.commitment)||!d||
    !keys(d,'rootHashHinkal,rootHashHinkalIndex,erc20TokenAddresses,amountChanges,inputNullifiers,outCommitments,encryptedOutputs,onChainEncryptedOutput,onChainCreation,slippageValues,feeStructure,stealthAddressStructure,timeStamp,calldataHash,emporiumMessage,publicSignalCount,relay,externalActionData,hookData,originalSender,extraData')||
    d.publicSignalCount!==signals||!same(d.hookData,{preHookContract:ZeroAddress,postHookContract:ZeroAddress,preHookMetadata:'0x00',postHookMetadata:'0x00'})||d.extraData!=='0x'||d.originalSender!==ZeroAddress||
    !/^(0|[1-9][0-9]{0,77})$/.test(d.rootHashHinkalIndex))throw Error('Unexpected local proof transport fields');
  const s=d.stealthAddressStructure,e=d.externalActionData,f=d.feeStructure;
  const calldataHash=computeHinkalEvmCalldataHash({publicSignalCount:d.publicSignalCount,relay:d.relay,message:d.emporiumMessage,externalAddress:e.externalAddress,
    externalActionId:e.externalActionId,externalActionMetadata:e.externalActionMetadata,slippageValues:d.slippageValues,encryptedOutputs:d.encryptedOutputs,
    onChainEncryptedOutput:d.onChainEncryptedOutput,onChainCreation:d.onChainCreation,fee:{token:f.feeToken,flat:f.flatFee,variableRate:f.variableRate},originalSender:d.originalSender}).toString();
  const amountChanges=d.amountChanges.map((x:string)=>(BigInt(x)<0n?HINKAL_FIELD+BigInt(x):BigInt(x)).toString());
  const signedHash=computeHinkalEvmSpendingHash({chainId:1,verifyingContract:request.expectedRequest.hinkalAddress,rootHashHinkal:d.rootHashHinkal,
    erc20TokenAddresses:d.erc20TokenAddresses,amountChanges,outTimeStamp:d.timeStamp,inNullifiers:d.inputNullifiers,outCommitments:d.outCommitments,
    calldataHash,message:d.emporiumMessage,outH1Ax:s.H1x,outH1Ay:s.H1y,H0Ax:s.H0x,H0Ay:s.H0y}).toString();
  const expected=[s.H1x,s.H1y,s.stealthAddress,d.emporiumMessage,d.rootHashHinkal,signedHash,...d.erc20TokenAddresses.map((x:string)=>BigInt(x).toString()),...amountChanges,...d.inputNullifiers.flat(),d.timeStamp,...d.outCommitments.flat(),calldataHash,s.H0x,s.H0y];
  const matching=(a:string[],b:string[])=>a.length===b.length&&a.every((x,i)=>BigInt(x)===BigInt(b[i]));
  if(calldataHash!==d.calldataHash||signedHash!==response.signedMessageHash||!matching(expected,bundle.mainPublicSignals)||
    !keys(cv,'tokenAddresses,inAmounts,inTimeStamps,inCommitments,inNullifiers,proof')||!same(cv.tokenAddresses,d.erc20TokenAddresses)||
    !same(cv.inNullifiers,d.inputNullifiers)||!same(cv.inAmounts,prepared.inAmounts)||!same(cv.inTimeStamps,prepared.inTimeStamps)||
    !matching([...cv.tokenAddresses.map((x:string)=>BigInt(x).toString()),...cv.inCommitments.flat(),...cv.inNullifiers.flat()],bundle.commitmentPublicSignals))throw Error('Local proof differs from the signed transaction');
  return payload;
}

