import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {z} from 'zod';
import {HINKAL_FIELD,computeHinkalEvmCalldataHash,type HinkalEvmSpendingPreimage} from './hinkal-evm-commitments';
import {parseHinkalPaymentRequest,hinkalPaymentFingerprint,hinkalPaymentResponseSchema} from './hinkal-payment-protocol';
import {inspectHinkalPreparedEnvelope,verifyHinkalEvmPreparedWitness} from './hinkal-prepared-witness';
import {reviewHinkalPrivatePayment,type HinkalPaymentPolicy} from './hinkal-payment-review';
import {verifyHinkalReturnedSignature} from './hinkal-returned-signature';
import {deriveHinkalOwnedNote,deriveHinkalRecipientCommitment,hashHinkalFields} from './hinkal-note-crypto';
import {checkHinkalJoblessWitness,attachHinkalJoblessSignature,hinkalJoblessReviewFingerprint,type HinkalJoblessCapsule} from './hinkal-jobless-proof';

const field=z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(x=>BigInt(x)<HINKAL_FIELD);
const merkleSchema=z.object({rootHashHinkal:field,rootHashHinkalIndex:z.string().regex(/^(0|[1-9][0-9]{0,77})$/),
  inCommitmentSiblings:z.array(z.array(z.array(field).length(25)).length(2)).length(1),
  inCommitmentSiblingSides:z.array(z.array(z.array(z.enum(['0','1'])).length(25)).length(2)).length(1)}).strict();
/** Research adapter: keeps the existing ISO request/response format. Capture
 * Merkle paths at preparation; the provider job ID is only local metadata.
 * This does not grant funded admission or certify the root's chain membership.
 */
export async function prepareHinkalJoblessPayment(input:{request:unknown;nullifyingKey:bigint;spendingPublicKey:[string,string];
  merkle:unknown;policy:HinkalPaymentPolicy;nowMs?:number}){
  const now=input.nowMs??Date.now(),request=parseHinkalPaymentRequest(input.request),merkle=merkleSchema.parse(input.merkle);
  const summary=await reviewHinkalPrivatePayment({intent:request.intent,expectedRequest:request.expectedRequest,envelope:request.envelope,
    nullifyingKey:input.nullifyingKey,spendingPublicKey:input.spendingPublicKey,policy:input.policy,nowMs:now});
  const witness=await verifyHinkalEvmPreparedWitness({expectedRequest:request.expectedRequest,envelope:request.envelope,
    acceptedEnclaveSigner:input.policy.enclaveSigner,nullifyingKey:input.nullifyingKey,spendingPublicKey:input.spendingPublicKey});
  const {response}=inspectHinkalPreparedEnvelope({expectedRequest:request.expectedRequest,envelope:request.envelope,acceptedEnclaveSigner:input.policy.enclaveSigner});
  const r=request.expectedRequest;
  if(r.erc20Addresses.length!==1||response.inAmounts.some(row=>row.length!==2)||response.outAmounts.some(row=>row.length!==1)||
    r.recipientAddress?.length!==1||r.recipientAmounts?.length!==1||
    response.rootHashHinkal!==merkle.rootHashHinkal)throw Error('Capture the exact prepared root and 1x2x2 Merkle witness before going offline');
  const outputs=[['0','0']],commitments=[['0','0']];
  for(let t=0;t<1;t++)if(BigInt(response.outAmounts[t][0])>0n){
    const own=await deriveHinkalOwnedNote({amount:response.outAmounts[t][0],token:r.erc20Addresses[t],timestamp:response.outTimeStamp,
      H0:[response.outNoteH0Ax[t][0],response.outNoteH0Ay[t][0]]},input.nullifyingKey,input.spendingPublicKey);
    outputs[t][0]=own.stealthAddress;commitments[t][0]=own.commitment;
  }
  const recipient=await parseHinkalPrivateRecipient(r.recipientAddress![0]);
  outputs[0][1]=recipient.stealthAddress;
  commitments[0][1]=await deriveHinkalRecipientCommitment({amount:r.recipientAmounts![0][0],token:r.erc20Addresses[0],timestamp:response.outTimeStamp,stealthAddress:recipient.stealthAddress});
  const message=(await hashHinkalFields([BigInt(r.messageSeed)])).toString();
  const calldataPreimage={publicSignalCount:16,relay:r.relay,message,externalAddress:r.externalAddress,
    externalActionId:'0',externalActionMetadata:r.externalActionMetadata,
    slippageValues:r.slippageValues,encryptedOutputs:response.encryptedOutputs,onChainEncryptedOutput:response.onChainEncryptedOutput,
    onChainCreation:r.onChainCreation,fee:{token:r.feeStructure.feeToken,flat:r.feeStructure.flatFee,variableRate:r.feeStructure.variableRate},
    originalSender:'0x0000000000000000000000000000000000000000'};
  const calldataHash=computeHinkalEvmCalldataHash(calldataPreimage).toString();
  // Public delta excludes the private recipient amount; it exposes only the relay fee.
  const amountChanges=r.amountChanges.map((x,t)=>{const delta=BigInt(x)+BigInt(r.recipientAmounts![0][t]);return (delta<0n?HINKAL_FIELD+delta:delta).toString();});
  const publicPreimage:HinkalEvmSpendingPreimage={chainId:1,verifyingContract:r.hinkalAddress,rootHashHinkal:response.rootHashHinkal,
    erc20TokenAddresses:r.erc20Addresses,amountChanges,outTimeStamp:response.outTimeStamp,inNullifiers:witness.inputNullifiers,outCommitments:commitments,
    calldataHash,message,outH1Ax:response.outH1Ax,outH1Ay:response.outH1Ay,H0Ax:response.h0Ax,H0Ay:response.h0Ay};
  const capsule:HinkalJoblessCapsule={kind:'hinkal-jobless-proof-capsule',version:1,createdAtMs:request.intent.createdAtMs,
    expiresAtMs:request.intent.expiresAtMs,publicPreimage,calldataPreimage,witness:{rootHashHinkal:response.rootHashHinkal,
      spendingPublicKey:input.spendingPublicKey,nullifyingPrivateKey:input.nullifyingKey.toString(),erc20TokenAddresses:r.erc20Addresses.map(a=>BigInt(a).toString()),
      amountChanges,inAmounts:response.inAmounts,inH0Ax:response.inH0Ax,inH0Ay:response.inH0Ay,inTimeStamps:response.inTimeStamps,
      inNullifiers:witness.inputNullifiers,inCommitmentSiblings:merkle.inCommitmentSiblings,inCommitmentSiblingSides:merkle.inCommitmentSiblingSides,
      outAmounts:[[response.outAmounts[0][0],r.recipientAmounts![0][0]]],outTimeStamp:response.outTimeStamp,outPublicKeys:outputs,outCommitments:commitments,calldataHash,
      messageSeed:r.messageSeed,H0Ax:response.h0Ax,H0Ay:response.h0Ay,signedMessageHash:response.signedMessageHash}};
  await checkHinkalJoblessWitness(capsule,now);
  return {request,capsule,merkleRootIndex:merkle.rootHashHinkalIndex,summary,
    rootChainMembershipVerified:false as const,fundedAdmissionGranted:false as const};
}
export async function attachHinkalExistingOfflinePayment(prepared:Awaited<ReturnType<typeof prepareHinkalJoblessPayment>>,
  input:unknown,policy:HinkalPaymentPolicy,nowMs=Date.now()){
  const response=hinkalPaymentResponseSchema.parse(input),request=prepared.request,pub=prepared.capsule.witness.spendingPublicKey;
  await verifyHinkalReturnedSignature(response,request,hinkalPaymentFingerprint(request),pub,policy.enclaveSigner,nowMs);
  const review=await checkHinkalJoblessWitness(prepared.capsule,nowMs);
  return attachHinkalJoblessSignature(prepared.capsule,{kind:'hinkal-jobless-signature',version:1,
    requestFingerprint:hinkalJoblessReviewFingerprint(review),signedMessageHash:response.signedMessageHash,
    spendingPublicKey:response.spendingPublicKey,eddsaSignature:response.eddsaSignature},nowMs);
}
