import nacl from 'tweetnacl';
import {blake2b} from '@noble/hashes/blake2b';
import {getAddress,getBytes,hexlify,keccak256,toBeHex} from 'ethers';
import {deriveHinkalOwnedNote,deriveHinkalStealthH1,deriveHinkalRecipientCommitment} from './hinkal-note-crypto';
import {parseHinkalPrivateRecipient} from './hinkal-private-recipient';
import {hinkalExpectedRequestSchema,inspectHinkalPreparedEnvelope} from './hinkal-prepared-witness';

type OwnedCipherNote={token:string;amount:string;timestamp:string;H0:string[]};
function viewingBoxKeys(view:bigint){
 const seed=getBytes(keccak256(toBeHex(view))),digest=nacl.hash(seed);seed.fill(0);const secret=digest.slice(0,32);digest.fill(0);
 try{return nacl.box.keyPair.fromSecretKey(secret);}finally{secret.fill(0);}
}
async function authenticateOwnedPacket(encrypted:string,note:OwnedCipherNote,own:{stealthAddress:string},keys:ReturnType<typeof viewingBoxKeys>){
 if(typeof encrypted!=='string'||!/^0x(?:[0-9a-fA-F]{2})+$/.test(encrypted)||encrypted.length>2050)throw Error('Invalid owned change ciphertext');
 const packet=getBytes(encrypted);if(packet[0]!==2||packet.length<201||packet.length>1024)throw Error('Unsupported owned change ciphertext framing');
 const ephemeral=packet.subarray(25,57),combined=new Uint8Array(64);combined.set(ephemeral);combined.set(keys.publicKey,32);
 const nonce=blake2b(combined,{dkLen:24});combined.fill(0);let contentKey:Uint8Array|null=null,plain:Uint8Array|null=null;
 try{
  if(nacl.scalarMult(keys.secretKey,ephemeral).every(v=>v===0))throw Error('Noncontributory owned change ciphertext key');
  contentKey=nacl.box.open(packet.subarray(57,105),nonce,ephemeral,keys.secretKey);
  if(!contentKey||contentKey.length!==32)throw Error('Owned change ciphertext key authentication failed');
  plain=nacl.secretbox.open(packet.subarray(185),packet.subarray(1,25),contentKey);if(!plain||plain.length>512)throw Error('Owned change ciphertext authentication failed');
  const fields=new TextDecoder('utf-8',{fatal:true}).decode(plain).split('0x');
  if(fields.length!==8||fields[0]!==''||fields.slice(1).some(v=>! /^(?:[0-9a-fA-F]{2})+$/.test(v)))throw Error('Invalid owned change plaintext fields');
  const [amount,token,stealth,time,x,y,encryption]=fields.slice(1);
  if([amount,stealth,x,y].some(v=>v.length>64)||token.length!==40||time.length>16||encryption.length!==64||
   BigInt('0x'+amount).toString()!==note.amount||getAddress('0x'+token)!==getAddress(note.token)||BigInt('0x'+stealth).toString()!==own.stealthAddress||
   BigInt('0x'+time).toString()!==note.timestamp||BigInt('0x'+x).toString()!==note.H0[0]||BigInt('0x'+y).toString()!==note.H0[1]||'0x'+encryption.toLowerCase()!==hexlify(keys.publicKey))throw Error('Owned change authenticated fields differ from approved note');
 }finally{nonce.fill(0);contentKey?.fill(0);plain?.fill(0);}
}
/** The same authenticated packet kernel, without a canonical-provider envelope.
 * A zero amount is checked as encrypted padding and never a spendable note. */
export async function verifyHinkalOwnedNoteCiphertext(input:{encrypted:string;note:OwnedCipherNote;nullifyingKey:bigint;spendingPublicKey:[string,string]}){
 const note={...input.note,H0:[...input.note.H0]};
 if(!/^(0|[1-9][0-9]{0,77})$/.test(note.amount))throw Error('Canonical owned note amount required.');
 const own=await deriveHinkalOwnedNote({...note,amount:note.amount==='0'?'1':note.amount},input.nullifyingKey,input.spendingPublicKey),keys=viewingBoxKeys(input.nullifyingKey);
 try{await authenticateOwnedPacket(input.encrypted,note,own,keys);return{ciphertextAuthenticated:true as const,zeroAmountPadding:note.amount==='0',spendableNote:note.amount!=='0',commitment:note.amount==='0'?'0':own.commitment};}
 finally{keys.secretKey.fill(0);}
}

/** Pure JS counterpart of SDK encryptUtxo, suitable for the --jitless key
 * process. Authenticate all own change and any same-view payment recipient
 * BEFORE signing. Foreign recipient key control remains unclaimed. */
export async function verifyHinkalPreparedOwnedOutputs(input:{request:unknown;prepared:ReturnType<typeof inspectHinkalPreparedEnvelope>['response'];nullifyingKey:bigint;spendingPublicKey:[string,string]}){
 const request=hinkalExpectedRequestSchema.parse(input.request),p=structuredClone(input.prepared),pub=structuredClone(input.spendingPublicKey),view=input.nullifyingKey;
 const keys=viewingBoxKeys(view);let selfCount=0,recipientCount=0;
 const inputCommitments=new Set(request.inputCommitments.map(v=>BigInt(v).toString())),inputNullifiers=new Set<string>(),outputs=new Set<string>(),ownNullifiers=new Set<string>();
 function admitOutput(commitment:string,nullifier?:string){
  if(inputCommitments.has(commitment)||outputs.has(commitment)||nullifier&&(inputNullifiers.has(nullifier)||ownNullifiers.has(nullifier)))throw Error('Duplicate output or output/input note alias is not spendable');
  outputs.add(commitment);if(nullifier)ownNullifiers.add(nullifier);
 }
 async function authenticate(encrypted:string,note:{token:string;amount:string;timestamp:string;H0:string[]}){
  const own=await deriveHinkalOwnedNote(note,view,pub);
  admitOutput(own.commitment,own.nullifier);
  await authenticateOwnedPacket(encrypted,note,own,keys);
 }
 try{
  const seenInputs=new Set<string>();
  for(let t=0;t<request.erc20Addresses.length;t++)for(let j=0;j<p.inAmounts[t].length;j++)if(p.inAmounts[t][j]!=='0'){
   const note=await deriveHinkalOwnedNote({token:request.erc20Addresses[t],amount:p.inAmounts[t][j],timestamp:p.inTimeStamps[t][j],H0:[p.inH0Ax[t][j],p.inH0Ay[t][j]]},view,pub);
   if(!inputCommitments.has(note.commitment)||seenInputs.has(note.commitment)||inputNullifiers.has(note.nullifier))throw Error('Prepared input note identity is incomplete or duplicated');
   seenInputs.add(note.commitment);inputNullifiers.add(note.nullifier);
  }
  if(seenInputs.size!==inputCommitments.size)throw Error('Prepared input selection differs from own notes');
  for(let t=0;t<request.erc20Addresses.length;t++){
   const token=request.erc20Addresses[t];
   for(let j=0;j<p.outAmounts[t].length;j++)if(p.outAmounts[t][j]!=='0'){
    await authenticate(p.encryptedOutputs[t][j],{token,amount:p.outAmounts[t][j],timestamp:p.outTimeStamp,H0:[p.outNoteH0Ax[t][j],p.outNoteH0Ay[t][j]]});selfCount++;
   }
   for(let j=0;j<(request.recipientAddress?.length??0);j++){
    const recipient=await parseHinkalPrivateRecipient(request.recipientAddress![j]),amount=request.recipientAmounts![j][t];if(amount==='0')continue;
    const H1=await deriveHinkalStealthH1(recipient.H0,view),own=await deriveHinkalOwnedNote({token,amount,timestamp:p.outTimeStamp,H0:recipient.H0},view,pub);
    if(JSON.stringify(H1)===JSON.stringify(recipient.H1)&&own.stealthAddress===recipient.stealthAddress){
     if(hexlify(keys.publicKey)!==recipient.encryptionPublicKey.toLowerCase())throw Error('Own recipient encryption key differs from this wallet');
     await authenticate(p.encryptedOutputs[t][p.outAmounts[t].length+j],{token,amount,timestamp:p.outTimeStamp,H0:recipient.H0});recipientCount++;
    }else admitOutput(await deriveHinkalRecipientCommitment({token,amount,timestamp:p.outTimeStamp,stealthAddress:recipient.stealthAddress}));
   }
  }
  return{ownedChangeOutputsAuthenticated:selfCount,ownRecipientOutputsAuthenticated:recipientCount,spendingAuthorized:false as const};
 }finally{keys.secretKey.fill(0);}
}
