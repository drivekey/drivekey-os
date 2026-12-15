import {parseHinkalUsdcDepositStep,hinkalUsdcDepositResponseSchema} from '../core/hinkal-usdc-deposit-review';
import {verifyHinkalAccount} from '../core/hinkal-account';
import {encodeHinkalAccount,decodeHinkalAccount,HINKAL_ACCOUNT_LIMIT} from './hinkal-enrollment-codec';
import {encodeVaultFrame,decodeVaultFrame} from './encrypted-vault-codec';
import {W,R} from './hinkal-boundary-format';
export const MAX_HINKAL_USDC_DEPOSIT_FRAME=32768,MAX_HINKAL_USDC_DEPOSIT_REQUEST=24576;
const actions=['approve-exact','revoke-before-approval','deposit']as const;
/** Only explicit fields cross into the key process. Public JSON is parsed in
 * the separate confined public parser, never decoded as an object in this codec. */
export function encodeHinkalUsdcDepositRequest(input:unknown){
 const q=parseHinkalUsdcDepositStep(input),w=new W();w.bytes(Buffer.from(q.observation.fork?'DKHNUSQ2':'DKHNUSQ1'));w.text(q.requestId,36);w.text(q.deviceId,36);w.bytes(Buffer.from(q.accountId.slice(2),'hex'));w.count(actions.indexOf(q.action));
 const p=q.deposit;w.text(p.transaction.from,42);w.text(p.transaction.to,42);w.text(p.transaction.data,8194);w.text(p.amountUnits,39);w.text(p.recipientInfo,512);
 const t=q.transaction;w.text(t.from,42);w.text(t.to,42);w.text(t.data,8194);w.text(t.nonce,66);w.text(t.gasLimit,66);w.text(t.maxFeePerGas,66);w.text(t.maxPriorityFeePerGas,66);
 w.text(q.maximumNetworkFeeWei,39);w.text(q.minimumNativeReserveWei,39);w.text(String(q.observedAtMs),16);w.text(String(q.expiresAtMs),16);
 const o=q.observation;w.text(o.allowanceUnits,78);w.text(o.usdcBalanceUnits,39);w.text(o.nativeBalanceWei,39);w.bytes(Buffer.from(o.blockHash.slice(2),'hex'));w.text(o.blockNumber,66);w.list(o.readerIdentities,256);
 if(o.fork){w.text(o.fork.sessionId,36);w.text(o.fork.upstreamAnchor.number,66);w.bytes(Buffer.from(o.fork.upstreamAnchor.hash.slice(2),'hex'));}
 w.bytes(Buffer.from(q.fingerprint.slice(2),'hex'));
 return w.finish(MAX_HINKAL_USDC_DEPOSIT_REQUEST);
}
export function decodeHinkalUsdcDepositRequest(frame:Buffer){
 const r=new R(frame,MAX_HINKAL_USDC_DEPOSIT_REQUEST),local=frame.subarray(0,8).equals(Buffer.from('DKHNUSQ2'));r.magic(local?'DKHNUSQ2':'DKHNUSQ1');const requestId=r.text(36),deviceId=r.text(36),accountId='0x'+r.bytes(32).toString('hex'),action=actions[r.count(2)];
 const deposit={kind:'drivekey-hinkal-public-usdc-deposit',version:1,transaction:{chainId:1,from:r.text(42),to:r.text(42),value:'0x0',data:r.text(8194)},amountUnits:r.text(39),recipientInfo:r.text(512),publicFunding:true,gasEstimateRequired:true,totalSpendCapApproved:false,fundingAuthorized:false};
 const transaction={chainId:1,from:r.text(42),to:r.text(42),value:'0x0',data:r.text(8194),nonce:r.text(66),gasLimit:r.text(66),maxFeePerGas:r.text(66),maxPriorityFeePerGas:r.text(66)},maximumNetworkFeeWei=r.text(39),minimumNativeReserveWei=r.text(39),observedAtMs=Number(r.text(16)),expiresAtMs=Number(r.text(16));
 const base={allowanceUnits:r.text(78),usdcBalanceUnits:r.text(39),nativeBalanceWei:r.text(39),blockHash:'0x'+r.bytes(32).toString('hex'),blockNumber:r.text(66),readerIdentities:r.list(2,256)};
 const fork=local?{kind:'owned-mainnet-fork' as const,sessionId:r.text(36),upstreamAnchor:{number:r.text(66),hash:'0x'+r.bytes(32).toString('hex')},mainnetAuthority:false as const}:undefined;
 const observation={...base,...(fork?{fork}:{})},fingerprint='0x'+r.bytes(32).toString('hex');r.end();
 const request=parseHinkalUsdcDepositStep({kind:'drivekey-hinkal-usdc-deposit-step',version:1,requestId,deviceId,accountId,action,deposit,transaction,maximumNetworkFeeWei,minimumNativeReserveWei,observedAtMs,expiresAtMs,observation,fingerprint});
 if(!frame.equals(encodeHinkalUsdcDepositRequest(request)))throw Error('Noncanonical USDC deposit request frame');return request;
}
export function encodeHinkalUsdcDepositSigningFrame(request:unknown,account:unknown,vault:unknown,fingerprint:string,password:string){
 if(!/^0x[0-9a-f]{64}$/.test(fingerprint)||typeof password!=='string'||password.length>256)throw Error('Invalid USDC deposit signing command');
 const w=new W();w.bytes(Buffer.from('DKHNUSK1'));w.field(encodeHinkalUsdcDepositRequest(request),MAX_HINKAL_USDC_DEPOSIT_REQUEST);w.field(encodeHinkalAccount(account),HINKAL_ACCOUNT_LIMIT);w.field(encodeVaultFrame(vault),512);w.bytes(Buffer.from(fingerprint.slice(2),'hex'));w.text(password,1024);return w.finish(MAX_HINKAL_USDC_DEPOSIT_FRAME);
}
export async function decodeHinkalUsdcDepositSigningFrame(frame:Buffer){
 const r=new R(frame,MAX_HINKAL_USDC_DEPOSIT_FRAME);r.magic('DKHNUSK1');
 const request=decodeHinkalUsdcDepositRequest(r.field(MAX_HINKAL_USDC_DEPOSIT_REQUEST)),account=(await verifyHinkalAccount(decodeHinkalAccount(r.field(HINKAL_ACCOUNT_LIMIT)))).account,
  vault=decodeVaultFrame(r.field(512)),fingerprint='0x'+r.bytes(32).toString('hex'),password=r.text(1024);r.end();if(password.length>256)throw Error('USDC deposit password limit');return{request,account,vault,fingerprint,password};
}
export function encodeHinkalUsdcDepositResponse(input:unknown){
 const s=hinkalUsdcDepositResponseSchema.parse(input),w=new W();w.bytes(Buffer.from('DKHNUSO1'));w.text(s.requestId,36);w.text(s.deviceId,36);w.bytes(Buffer.from(s.fingerprint.slice(2),'hex'));w.text(s.signedAt,64);w.text(s.rawSignedTransaction,16386);w.bytes(Buffer.from(s.transactionHash.slice(2),'hex'));w.text(s.approvalSignature,132);return w.finish(24000);
}
export function decodeHinkalUsdcDepositResponse(frame:Buffer){
 const r=new R(frame,24000);r.magic('DKHNUSO1');const requestId=r.text(36),deviceId=r.text(36),fingerprint='0x'+r.bytes(32).toString('hex'),signedAt=r.text(64),rawSignedTransaction=r.text(16386),transactionHash='0x'+r.bytes(32).toString('hex'),approvalSignature=r.text(132);r.end();
 return hinkalUsdcDepositResponseSchema.parse({kind:'drivekey-hinkal-usdc-deposit-response',version:1,requestId,deviceId,fingerprint,signedAt,rawSignedTransaction,transactionHash,approvalSignature});
}
