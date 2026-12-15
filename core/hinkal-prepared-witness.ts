import {id} from 'ethers';
import {z} from 'zod';
import {inspectHinkalEnvelope} from './hinkal-envelope';
import {computeHinkalEvmCalldataHash, computeHinkalEvmSpendingHash, HINKAL_FIELD} from './hinkal-evm-commitments';
import {deriveHinkalOwnedNote, deriveHinkalRecipientCommitment, deriveHinkalStealthH1, hashHinkalFields} from './hinkal-note-crypto';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';

const scalar = z.string().regex(/^(0|[1-9][0-9]{0,77})$/).refine(s => BigInt(s) < HINKAL_FIELD);
const commitment = z.union([scalar, z.string().regex(/^0x[0-9a-fA-F]{2,64}$/)
  .refine(s => BigInt(s) < HINKAL_FIELD)]);
const signed = z.string().regex(/^(0|[1-9][0-9]{0,76}|-[1-9][0-9]{0,76})$/)
  .refine(s => BigInt(s) > -HINKAL_FIELD / 2n && BigInt(s) < HINKAL_FIELD / 2n);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const hex = z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/).max(16386);
const row = z.array(scalar).min(1).max(8);
const matrix = z.array(row).min(1).max(5);
export const hinkalExpectedRequestSchema = z.object({
  chainId: z.string().regex(/^[1-9][0-9]{0,14}$/), hinkalAddress: address,
  erc20Addresses: z.array(address).min(1).max(5), amountChanges: z.array(signed).min(1).max(5),
  externalAddress: address, relay: address,
  feeStructure: z.object({feeToken: address, flatFee: scalar, variableRate: scalar}).strict(),
  externalActionId: z.enum(['', 'Lifi', 'Transact']), externalActionMetadata: hex,
  onChainCreation: z.array(z.boolean()).max(5),
  recipientAddress: z.array(z.string().max(512)).max(8).nullable(),
  recipientAmounts: z.array(z.array(scalar).min(1).max(5)).max(8).nullable(),
  selfOutputAmounts: z.array(scalar).min(1).max(8).nullable(),
  inputCommitments: z.array(commitment).min(1).max(30),
  useBlockedUtxos: z.literal(false), createBlockedUtxos: z.literal(false),
  messageSeed: scalar, skipLock: z.literal(false), slippageValues: z.array(signed).min(1).max(5),
}).strict();
const requestSchema = hinkalExpectedRequestSchema;
export type HinkalEvmExpectedRequest = z.infer<typeof requestSchema>;
// Published EVM pending-note wire format. The live provider echoes an explicit
// null inputCommitments alongside speculative; logical intent still selects
// the exact nonzero commitments independently below.
export const hinkalSpeculativeTreeSchema = z.object({
  pendingLeaves:z.array(scalar).min(1).max(64),
  inputUtxos:z.array(z.array(z.object({amount:scalar,erc20TokenAddress:address,mintAddress:z.literal(''),
    timeStamp:scalar,stealthAddress:scalar,isBlocked:z.literal(false),H0:z.tuple([scalar,scalar])}).strict()).max(8)).min(1).max(5),
}).strict();
const speculativeRequestSchema=requestSchema.omit({inputCommitments:true}).extend({inputCommitments:z.null(),speculative:hinkalSpeculativeTreeSchema}).strict();
const providerRequestSchema=z.union([requestSchema,speculativeRequestSchema]);
export function makeHinkalProviderRequest(expectedRequest:unknown,speculative?:unknown){
  const request=requestSchema.parse(expectedRequest);
  if(speculative===undefined)return request;
  return speculativeRequestSchema.parse({...request,inputCommitments:null,speculative});
}
const responseSchema = z.object({
  jobId: z.string().min(1).max(256), signedMessageHash: scalar, request: providerRequestSchema,
  rootHashHinkal: scalar, outTimeStamp: scalar, outH1Ax: scalar, outH1Ay: scalar,
  h0Ax: scalar, h0Ay: scalar, outAmounts: matrix, outNoteH0Ax: matrix, outNoteH0Ay: matrix,
  messageSeed: scalar, encryptedOutputs: z.array(z.array(hex).max(16)).max(5),
  onChainEncryptedOutput: hex, inAmounts: matrix, inH0Ax: matrix, inH0Ay: matrix,
  inTimeStamps: matrix, relay: address,
}).strict();
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
  return JSON.stringify(value);
}
function dimensions(values: string[][], count: number, columns?: number) {
  if (values.length !== count || values.some(r => r.length !== (columns ?? values[0].length))) {
    throw Error('Hinkal witness dimensions mismatch.');
  }
}

export function inspectHinkalPreparedEnvelope(args: {
  expectedRequest: unknown; envelope: string; acceptedEnclaveSigner: string;
}) {
  const request = requestSchema.parse(args.expectedRequest);
  const envelope = inspectHinkalEnvelope(args.envelope, args.acceptedEnclaveSigner);
  const response = responseSchema.parse(envelope.payload);
  const wireRequest=response.request;
  if('speculative' in wireRequest){
    const {inputCommitments:expectedInputs,...expectedCommon}=request;
    const {inputCommitments:wireInputs,speculative,...wireCommon}=wireRequest;
    if(wireInputs!==null||canonical(expectedCommon)!==canonical(wireCommon)||speculative.inputUtxos.length!==request.erc20Addresses.length)
      throw Error('Hinkal prepared request changed.');
  }else if (canonical(request) !== canonical(wireRequest)) throw Error('Hinkal prepared request changed.');
  if (request.relay !== response.relay || request.messageSeed !== response.messageSeed) throw Error('Hinkal relay or message seed changed.');
  // Keep the original signed envelope and full wire request intact. The logical
  // request is a distinct intent; it never replaces data inside signed bytes.
  return {request, envelope, response,wireRequest};
}

/** Validates the EVM note witness, without granting signing permission. */
export async function verifyHinkalEvmPreparedWitness(args: {
  expectedRequest: unknown; envelope: string; acceptedEnclaveSigner: string;
  nullifyingKey: bigint; spendingPublicKey: [string, string];
}) {
  const {request, envelope, response,wireRequest} = inspectHinkalPreparedEnvelope(args);
  const count = request.erc20Addresses.length, selfCount = request.selfOutputAmounts?.length ?? 1;
  if (new Set(request.erc20Addresses.map(x => x.toLowerCase())).size !== count) throw Error('Duplicate Hinkal token.');
  if (request.amountChanges.length !== count || request.slippageValues.length !== count || request.onChainCreation.length !== count) {
    throw Error('Hinkal request token dimensions mismatch.');
  }
  if (request.onChainCreation.some(Boolean)) {
    const H1 = await deriveHinkalStealthH1([response.h0Ax, response.h0Ay], args.nullifyingKey);
    if (H1[0] !== response.outH1Ax || H1[1] !== response.outH1Ay) {
      throw Error('Hinkal on-chain output is not bound to the local key.');
    }
    if (response.onChainEncryptedOutput === '0x') throw Error('Missing Hinkal on-chain encrypted output.');
  }
  if (request.selfOutputAmounts && count !== 1) throw Error('Hinkal split self-output requires one token.');
  const recipients = request.recipientAddress ?? [], recipientAmounts = request.recipientAmounts ?? [];
  const recipientDetails = await Promise.all(recipients.map(parseHinkalPrivateRecipient));
  if (recipients.length !== recipientAmounts.length || recipientAmounts.some(r => r.length !== count)) throw Error('Hinkal recipient dimensions mismatch.');
  for (const values of [response.inAmounts, response.inH0Ax, response.inH0Ay, response.inTimeStamps]) dimensions(values, count, response.inAmounts[0].length);
  for (const values of [response.outAmounts, response.outNoteH0Ax, response.outNoteH0Ay]) dimensions(values, count, selfCount);
  if (response.encryptedOutputs.length !== count || response.encryptedOutputs.some(r => r.length !== selfCount + recipients.length)) {
    throw Error('Hinkal encrypted output dimensions mismatch.');
  }
  const seen = new Set<string>(), nullifiers: string[][] = [], commitments: string[][] = [];
  for (let tokenIndex = 0; tokenIndex < count; tokenIndex++) {
    const token = request.erc20Addresses[tokenIndex];
    const inputRow: string[] = [], outputRow: string[] = [];
    for (let i = 0; i < response.inAmounts[tokenIndex].length; i++) {
      if (response.inAmounts[tokenIndex][i] === '0') { inputRow.push('0'); continue; }
      const note = await deriveHinkalOwnedNote({token, amount: response.inAmounts[tokenIndex][i],
        timestamp: response.inTimeStamps[tokenIndex][i], H0: [response.inH0Ax[tokenIndex][i], response.inH0Ay[tokenIndex][i]]},
        args.nullifyingKey, args.spendingPublicKey);
      if (seen.has(note.commitment)) throw Error('Duplicate Hinkal input note.');
      seen.add(note.commitment); inputRow.push(note.nullifier);
    }
    const inputTotal = response.inAmounts[tokenIndex].reduce((sum, amount) => sum + BigInt(amount), 0n);
    const selfTotal = response.outAmounts[tokenIndex].reduce((sum, amount) => sum + BigInt(amount), 0n);
    if (inputTotal + BigInt(request.amountChanges[tokenIndex]) !== selfTotal) throw Error('Hinkal self-output balance mismatch.');
    if (request.selfOutputAmounts && canonical(request.selfOutputAmounts) !== canonical(response.outAmounts[tokenIndex])) throw Error('Hinkal self-output amounts changed.');
    for (let i = 0; i < selfCount; i++) {
      if (response.outAmounts[tokenIndex][i] === '0') { outputRow.push('0'); continue; }
      const note = await deriveHinkalOwnedNote({token, amount: response.outAmounts[tokenIndex][i], timestamp: response.outTimeStamp,
        H0: [response.outNoteH0Ax[tokenIndex][i], response.outNoteH0Ay[tokenIndex][i]]}, args.nullifyingKey, args.spendingPublicKey);
      outputRow.push(note.commitment);
    }
    for (let i = 0; i < recipients.length; i++) {
      const amount = recipientAmounts[i][tokenIndex];
      outputRow.push(amount === '0' ? '0' : await deriveHinkalRecipientCommitment({token, amount, timestamp: response.outTimeStamp, stealthAddress: recipientDetails[i].stealthAddress}));
    }
    nullifiers.push(inputRow); commitments.push(outputRow);
  }
  const selected = request.inputCommitments.map(c => BigInt(c).toString());
  if (seen.size !== selected.length || new Set(selected).size !== seen.size ||
      !selected.every(c => seen.has(c))) throw Error('Hinkal input note selection changed.');
  if('speculative' in wireRequest){
    const supplied=new Set<string>();
    for(const [tokenIndex,notes] of wireRequest.speculative.inputUtxos.entries())for(const candidate of notes){
      if(candidate.erc20TokenAddress.toLowerCase()!==request.erc20Addresses[tokenIndex].toLowerCase())throw Error('Hinkal speculative token changed.');
      if(candidate.amount==='0'){
        if(candidate.timeStamp!=='0'||candidate.stealthAddress!=='0'||candidate.H0.some(v=>v!=='0'))throw Error('Hinkal speculative padding changed.');
        continue;
      }
      const owned=await deriveHinkalOwnedNote({token:candidate.erc20TokenAddress,amount:candidate.amount,timestamp:candidate.timeStamp,H0:candidate.H0},args.nullifyingKey,args.spendingPublicKey);
      if(owned.stealthAddress!==candidate.stealthAddress||!seen.has(owned.commitment)||supplied.has(owned.commitment))throw Error('Hinkal speculative input note selection changed.');
      supplied.add(owned.commitment);
    }
    if(supplied.size!==seen.size)throw Error('Hinkal speculative input note selection changed.');
  }
  const amountChanges = request.amountChanges.map((amount, tokenIndex) => BigInt(amount) + recipientAmounts.reduce((sum, r) => sum + BigInt(r[tokenIndex]), 0n));
  const message = (await hashHinkalFields([BigInt(request.messageSeed)])).toString();
  const publicSignalCount = 2 + count + count + 1 + nullifiers.flat().length + commitments.flat().length + 1 + 1 + 5;
  const calldataHash = computeHinkalEvmCalldataHash({publicSignalCount, relay: request.relay, message,
    externalAddress: request.externalAddress, externalActionId: request.externalActionId ? (BigInt(id(request.externalActionId)) % HINKAL_FIELD).toString() : '0',
    externalActionMetadata: request.externalActionMetadata, slippageValues: request.slippageValues,
    encryptedOutputs: response.encryptedOutputs, onChainEncryptedOutput: response.onChainEncryptedOutput,
    onChainCreation: request.onChainCreation, fee: {token: request.feeStructure.feeToken, flat: request.feeStructure.flatFee, variableRate: request.feeStructure.variableRate},
    originalSender: '0x0000000000000000000000000000000000000000'}).toString();
  const hash = computeHinkalEvmSpendingHash({chainId: Number(request.chainId), verifyingContract: request.hinkalAddress,
    rootHashHinkal: response.rootHashHinkal, erc20TokenAddresses: request.erc20Addresses,
    amountChanges: amountChanges.map(n => (n < 0n ? HINKAL_FIELD + n : n).toString()), outTimeStamp: response.outTimeStamp,
    inNullifiers: nullifiers, outCommitments: commitments, calldataHash, message,
    outH1Ax: response.outH1Ax, outH1Ay: response.outH1Ay, H0Ax: response.h0Ax, H0Ay: response.h0Ay}).toString();
  if (hash !== response.signedMessageHash) throw Error('Hinkal spending hash does not match reconstructed notes and calldata.');
  return {jobId: response.jobId, signedMessageHash: hash, payloadDigest: envelope.payloadDigest,
    outputTimestamp: response.outTimeStamp, inputNullifiers: nullifiers,
    noteWitnessVerified: true as const, spendingAuthorized: false as const,
    routePolicyVerified: false as const, request,wireRequest};
}
