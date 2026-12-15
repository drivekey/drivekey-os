import {z} from 'zod';
import {Interface,Transaction,ZeroAddress,getAddress,keccak256,verifyMessage,formatUnits} from 'ethers';
import {multiPublicSchema} from './multi-public-schema';
import {LIFI_PINS} from './lifi-pins';
import {ETHEREUM_IDENTITIES} from './ethereum-contract-identity';
import {LIFI_CURRENT_PINS,LIFI_CURRENT_FEE_RECIPIENT,LIFI_CURRENT_EXECUTOR_SELECTOR} from './lifi-current-pins';
import {inspectPublicLifiNativeRoute} from './hinkal-lifi-route';
import {inspectPublicLifiUsdcEthRoute} from './hinkal-usdc-eth-route';
export const LIFI_USDC=ETHEREUM_IDENTITIES.USDC.address;
export const LIFI_NATIVE='0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
export const LIFI_ABI=new Interface([
 'function swapTokensMultipleV3NativeToERC20(bytes32,string,string,address,uint256,(address callTo,address approveTo,address sendingAssetId,address receivingAssetId,uint256 fromAmount,bytes callData,bool requiresDeposit)[]) payable',
 'event LiFiGenericSwapCompleted(bytes32 indexed transactionId,string integrator,string referrer,address receiver,address fromAssetId,address toAssetId,uint256 fromAmount,uint256 toAmount)',
]);
export const LIFI_FEE_ABI=new Interface(['function forwardNativeFees((address recipient,uint256 amount)[]) payable']);
export const LIFI_SUSHI_ABI=new Interface(['function snwap(address,uint256,address,address,uint256,address,bytes) payable returns(uint256)']);
export const LIFI_MAX_VALUE=5_000_000_000_000_000n,LIFI_MAX_GAS_COST=1_000_000_000_000_000n;
const quantity=z.string().max(39).regex(/^(0|[1-9]\d*)$/).refine(v=>BigInt(v)<2n**128n);
const hex=z.string().max(20000).regex(/^0x(?:[0-9a-f]{2})+$/);
const digest=z.string().regex(/^0x[0-9a-f]{64}$/);
const address=z.string().refine(v=>{try{return getAddress(v)!==ZeroAddress;}catch{return false;}});
const legacyLifiRequestSchema=z.object({version:z.literal(9),kind:z.literal('lifi-native-swap'),network:z.literal('ethereum'),chainId:z.literal(1),
 requestId:z.string().uuid(),deviceId:z.string().uuid(),createdAt:z.string().datetime(),expiresAt:z.string().datetime(),from:address,
 amount:quantity,minimumOutput:quantity,quotedOutput:quantity,providerFee:quantity,slippageBps:z.union([z.literal(25),z.literal(50),z.literal(100)]),
 quoteId:z.string().min(1).max(200),identityDigest:digest,unsignedTransaction:hex,fingerprint:digest}).strict();
export const currentLifiRequestSchema=legacyLifiRequestSchema.extend({version:z.literal(10),kind:z.enum(['lifi-native-swap','lifi-usdc-swap','lifi-usdc-approval']),slippageBps:z.union([z.literal(0),z.literal(25),z.literal(50),z.literal(100)])}).strict();
export const lifiRequestSchema=z.discriminatedUnion('version',[legacyLifiRequestSchema,currentLifiRequestSchema]);
export type LifiRequest=z.infer<typeof lifiRequestSchema>;
export type CurrentLifiRequest=z.infer<typeof currentLifiRequestSchema>;
export const lifiResponseSchema=z.object({version:z.union([z.literal(9),z.literal(10)]),requestId:z.string().uuid(),deviceId:z.string().uuid(),fingerprint:digest,signedAt:z.string().datetime(),rawSignedTransaction:hex,approvalSignature:z.string().regex(/^0x[0-9a-f]{130}$/),transactionHash:digest}).strict();
export type LifiResponse=z.infer<typeof lifiResponseSchema>;
function canonical(v:unknown):unknown{if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canonical(x)]));return v;}
const hash=(v:unknown)=>keccak256(new TextEncoder().encode(JSON.stringify(canonical(v))));
export const LIFI_IDENTITY_DIGEST=hash({pins:LIFI_PINS,usdc:ETHEREUM_IDENTITIES.USDC});
export const LIFI_CURRENT_IDENTITY_DIGEST=hash({version:10,pins:LIFI_CURRENT_PINS,feeRecipient:LIFI_CURRENT_FEE_RECIPIENT,executorSelector:LIFI_CURRENT_EXECUTOR_SELECTOR});
export const lifiFingerprint=(r:Omit<LifiRequest,'fingerprint'>|LifiRequest)=>hash([r.version===9?'DriveKey LI.FI native swap v9':'DriveKey LI.FI Ethereum v10',Object.fromEntries(Object.entries(r).filter(([k])=>k!=='fingerprint'))]);
export const lifiApproval=(r:LifiRequest)=>(r.version===9?'DriveKey LI.FI native swap approval v9\n':'DriveKey LI.FI Ethereum approval v10\n')+r.fingerprint;
const same=(a:string,b:string)=>getAddress(a)===getAddress(b);
function requireThat(ok:boolean,message:string){if(!ok)throw Error(message);}
function decodeCanonical(abi:Interface,name:string,data:string){const d=abi.decodeFunctionData(name,data);requireThat(abi.encodeFunctionData(name,d).toLowerCase()===data.toLowerCase(),'Noncanonical LI.FI calldata.');return d;}
// Native-only: no ERC20 approvals or wallet transferFrom calls. Two independently
// pinned output guards bind canonical USDC to the Diamond, then to the owner.
export function decodeLifiCall(data:string,owner:string,amount:bigint,minimum:bigint,fee:bigint){
 const d=decodeCanonical(LIFI_ABI,'swapTokensMultipleV3NativeToERC20',data),swaps=d[5];
 requireThat(d[1]==='drivekey'&&d[2]===ZeroAddress&&same(d[3],owner)&&d[4]===minimum,'LI.FI recipient or minimum differs from approval.');
 requireThat(swaps.length===2,'Unsupported LI.FI route.');
 const f=swaps[0],s=swaps[1];
 requireThat(same(f.callTo,LIFI_PINS.FeeForwarder.address)&&same(f.approveTo,f.callTo)&&same(f.sendingAssetId,ZeroAddress)&&same(f.receivingAssetId,ZeroAddress)&&f.fromAmount===amount&&f.requiresDeposit===true,'Unsupported LI.FI fee call.');
 const fees=decodeCanonical(LIFI_FEE_ABI,'forwardNativeFees',f.callData)[0];
 requireThat(fees.length===1&&same(fees[0].recipient,'0xc06ebbefd94032b85424d51906e2a335efae264b')&&fees[0].amount===fee&&fee>0n&&fee*10000n<=amount*25n,'LI.FI fee exceeds the 0.25% cap or uses a different recipient.');
 requireThat(same(s.callTo,LIFI_PINS.Sushi.address)&&same(s.approveTo,s.callTo)&&same(s.sendingAssetId,ZeroAddress)&&same(s.receivingAssetId,LIFI_USDC)&&s.fromAmount===amount-fee&&s.requiresDeposit===false,'Unsupported LI.FI swap call.');
 const swap=decodeCanonical(LIFI_SUSHI_ABI,'snwap',s.callData);
 requireThat(same(swap[0],LIFI_NATIVE)&&swap[1]===amount-fee&&same(swap[2],LIFI_PINS.Diamond.address)&&same(swap[3],LIFI_USDC)&&swap[4]>=minimum&&same(swap[5],LIFI_PINS.Executor.address),'Sushi amount, recipient, executor or minimum differs from approval.');
 requireThat(typeof swap[6]==='string'&&swap[6].length<=12000&&swap[6].startsWith('0x6be92b89'),'Unsupported Sushi executor payload.');
 return {transactionId:String(d[0]),routeHash:keccak256(swap[6])};
}
export const LIFI_USDC_APPROVAL_ABI=new Interface(['function approve(address spender,uint256 amount) returns(bool)','function allowance(address owner,address spender) view returns(uint256)','function balanceOf(address owner) view returns(uint256)','event Approval(address indexed owner,address indexed spender,uint256 value)']);
export const LIFI_MAX_USDC=5_000_000n;
export function currentLifiRoutePolicy(owner:string){return {
 adapter:getAddress(owner),diamond:LIFI_CURRENT_PINS.Diamond.address,feeForwarder:LIFI_CURRENT_PINS.FeeForwarder.address,
 feeRecipient:LIFI_CURRENT_FEE_RECIPIENT,sushi:LIFI_CURRENT_PINS.Sushi.address,executor:LIFI_CURRENT_PINS.Executor.address,executorSelector:LIFI_CURRENT_EXECUTOR_SELECTOR,
};}
/** The same finite decoders used by private routes, with a fixed public wallet
 * receiver. Code/storage authentication remains an online preflight obligation. */
export function decodeCurrentLifiCall(r:CurrentLifiRequest){
 const tx=Transaction.from(r.unsignedTransaction),amount=BigInt(r.amount),minimum=BigInt(r.minimumOutput);
 if(r.kind==='lifi-usdc-approval'){
  requireThat(!!tx.to&&same(tx.to,LIFI_USDC)&&tx.value===0n&&tx.data===LIFI_USDC_APPROVAL_ABI.encodeFunctionData('approve',[LIFI_CURRENT_PINS.Diamond.address,amount]),'LI.FI allowance differs from exact approval.');
  return {transactionId:null,routeHash:keccak256(tx.data),integratorLabel:null};
 }
 requireThat(!!tx.to&&same(tx.to,LIFI_CURRENT_PINS.Diamond.address)&&tx.value===(r.kind==='lifi-native-swap'?amount:0n),'LI.FI swap target or value differs.');
 const policy=currentLifiRoutePolicy(r.from);
 const route=r.kind==='lifi-native-swap'?
  inspectPublicLifiNativeRoute(tx.data,{inputWei:amount,minimumGrossUsdc:minimum,maximumLifiFeeBps:25},policy):
  inspectPublicLifiUsdcEthRoute(tx.data,{inputUsdc:amount,minimumGrossEthWei:minimum,maximumLifiFeeBps:25},policy);
 requireThat(('lifiFeeWei' in route?route.lifiFeeWei:route.lifiFeeUsdc)===r.providerFee,'LI.FI fee differs from exact review.');
 return {transactionId:route.transactionId,routeHash:route.executorPayloadHash,integratorLabel:route.integratorLabel};
}
export function validateLifiRequest(input:unknown,now=Date.now(),checkExpiry=true):LifiRequest{
 const r=lifiRequestSchema.parse(input),tx=Transaction.from(r.unsignedTransaction),created=Date.parse(r.createdAt),expires=Date.parse(r.expiresAt);
 requireThat(Number.isSafeInteger(now)&&created<=now+60000&&expires>created&&expires-created<=30*60000,'Invalid LI.FI approval window.');
 if(checkExpiry)requireThat(now<expires,'LI.FI approval expired. Prepare a fresh request.');
 requireThat(r.identityDigest===(r.version===9?LIFI_IDENTITY_DIGEST:LIFI_CURRENT_IDENTITY_DIGEST),'LI.FI signer identities differ. Update the offline signer.');
 const amount=BigInt(r.amount),minimum=BigInt(r.minimumOutput),quoted=BigInt(r.quotedOutput);
 const permission=r.kind==='lifi-usdc-approval';
 if(permission)requireThat(amount<=LIFI_MAX_USDC&&minimum===0n&&quoted===0n&&r.providerFee==='0'&&r.slippageBps===0&&r.quoteId==='allowance','Invalid LI.FI bounded allowance context.');
 else requireThat(amount>0n&&amount<=(r.kind==='lifi-native-swap'?LIFI_MAX_VALUE:LIFI_MAX_USDC)&&minimum>0n&&minimum<=quoted&&r.slippageBps>0&&minimum*10000n>=quoted*BigInt(10000-r.slippageBps)-(r.version===9?10000n:0n),'Invalid LI.FI amount or slippage.');
 requireThat(!tx.signature&&tx.type===2&&tx.chainId===1n&&!!tx.to&&!tx.accessList?.length&&!tx.authorizationList?.length&&tx.unsignedSerialized===r.unsignedTransaction,'LI.FI transaction differs from approval.');
 requireThat(tx.nonce<=4294967295&&tx.gasLimit>=21000n&&tx.gasLimit<=1000000n&&!!tx.maxFeePerGas&&tx.maxPriorityFeePerGas!==null&&tx.maxPriorityFeePerGas>=0n&&tx.maxPriorityFeePerGas<=tx.maxFeePerGas&&tx.gasLimit*tx.maxFeePerGas<=LIFI_MAX_GAS_COST,'LI.FI gas budget exceeds the supported cap.');
 if(r.version===9){requireThat(same(tx.to!,LIFI_PINS.Diamond.address)&&tx.value===amount,'LI.FI transaction differs from approval.');decodeLifiCall(tx.data,r.from,amount,minimum,BigInt(r.providerFee));}
 else decodeCurrentLifiCall(r);
 requireThat(lifiFingerprint(r)===r.fingerprint,'LI.FI request fingerprint mismatch.');return r;
}
export function verifyLifiResponse(input:unknown,request:unknown,wallet:unknown,now=Date.now(),checkExpiry=true){
 const r=validateLifiRequest(request,now,checkExpiry),w=multiPublicSchema.parse(wallet),s=lifiResponseSchema.parse(input),tx=Transaction.from(s.rawSignedTransaction);
 requireThat(s.version===r.version&&w.deviceId===r.deviceId&&same(w.evmAddress,r.from)&&s.deviceId===r.deviceId&&s.requestId===r.requestId&&s.fingerprint===r.fingerprint&&tx.unsignedSerialized===r.unsignedTransaction&&!!tx.from&&same(tx.from,r.from)&&tx.hash===s.transactionHash&&same(verifyMessage(lifiApproval(r),s.approvalSignature),r.from),'Signed response does not match the LI.FI approval.');
 requireThat(Date.parse(s.signedAt)>=Date.parse(r.createdAt)-60000&&Date.parse(s.signedAt)<Date.parse(r.expiresAt)&&Date.parse(s.signedAt)<=now+60000,'Invalid LI.FI signing time.');return s;
}
export function lifiReview(input:unknown,checkExpiry=true){
 const r=validateLifiRequest(input,Date.now(),checkExpiry),tx=Transaction.from(r.unsignedTransaction);
 if(r.version===10){
  const permission=r.kind==='lifi-usdc-approval',native=r.kind==='lifi-native-swap',inputAsset=native?'ETH':'USDC',outputAsset=native?'USDC':'ETH';
  return {action:permission?'approval':'swap',network:'Ethereum mainnet · chain 1',requiredSigner:'LI.FI Ethereum approval version 10',provider:'LI.FI / Sushi',from:r.from,recipient:permission?LIFI_CURRENT_PINS.Diamond.address:r.from,
   amount:formatUnits(r.amount,native?18:6)+' '+inputAsset,minimumReceived:permission?'No swap':formatUnits(r.minimumOutput,native?6:18)+' '+outputAsset,estimatedReceived:permission?'No swap':formatUnits(r.quotedOutput,native?6:18)+' '+outputAsset,
   outputContract:permission?'Not applicable':native?LIFI_USDC:'Native ETH',providerFee:formatUnits(r.providerFee,native?18:6)+' '+inputAsset+' (included)',maximumGas:formatUnits(tx.gasLimit*tx.maxFeePerGas!,18)+' ETH (additional)',
   maximumTotal:permission?'No token transfer; gas paid in ETH':formatUnits(r.amount,native?18:6)+' '+inputAsset+' plus maximum gas',router:LIFI_CURRENT_PINS.Diamond.address,nonce:String(tx.nonce),gasLimit:String(tx.gasLimit),maxFeePerGasWei:String(tx.maxFeePerGas),maxPriorityFeePerGasWei:String(tx.maxPriorityFeePerGas),expiresAt:r.expiresAt,fingerprint:r.fingerprint,contractIdentities:r.identityDigest,
   slippageBps:String(r.slippageBps),approval:permission?(r.amount==='0'?'Revoke USDC allowance':'Set exact USDC allowance'):'Only the displayed input may be spent',
   routerCodeHash:LIFI_CURRENT_PINS.Diamond.codeHash,facet:LIFI_CURRENT_PINS.Facet.address,facetCodeHash:LIFI_CURRENT_PINS.Facet.codeHash,feeForwarder:LIFI_CURRENT_PINS.FeeForwarder.address,feeForwarderCodeHash:LIFI_CURRENT_PINS.FeeForwarder.codeHash,sushiRouter:LIFI_CURRENT_PINS.Sushi.address,sushiRouterCodeHash:LIFI_CURRENT_PINS.Sushi.codeHash,executor:LIFI_CURRENT_PINS.Executor.address,executorCodeHash:LIFI_CURRENT_PINS.Executor.codeHash,safeExecutor:LIFI_CURRENT_PINS.SafeExecutor.address,safeExecutorCodeHash:LIFI_CURRENT_PINS.SafeExecutor.codeHash,
   identityWarning:'Bundled expected identities; online preparation and submission must check code, USDC implementation and Diamond selector/configuration storage.',
   warning:permission?'Exact bounded allowance for the displayed Diamond. Application expiry cannot revoke signed approval bytes.':
    'No on-chain deadline: expiry cannot revoke signed bytes. Exact input and minimum output are enforced; routing is delegated to the pinned Sushi executor. Retain the request and reconcile the nonce before another operation.'};
 }
 return {action:'swap',network:'Ethereum mainnet · chain 1',requiredSigner:'LI.FI native swap · approval version 9',provider:'LI.FI / Sushi',from:r.from,recipient:r.from,
 amount:formatUnits(r.amount,18)+' ETH',minimumReceived:formatUnits(r.minimumOutput,6)+' USDC',estimatedReceived:formatUnits(r.quotedOutput,6)+' USDC',outputContract:LIFI_USDC,
 providerFee:formatUnits(r.providerFee,18)+' ETH (included)',maximumGas:formatUnits(tx.gasLimit*tx.maxFeePerGas!,18)+' ETH (additional)',maximumTotal:formatUnits(tx.value+tx.gasLimit*tx.maxFeePerGas!,18)+' ETH',
 router:LIFI_PINS.Diamond.address,nonce:String(tx.nonce),gasLimit:String(tx.gasLimit),maxFeePerGasWei:String(tx.maxFeePerGas),maxPriorityFeePerGasWei:String(tx.maxPriorityFeePerGas),expiresAt:r.expiresAt,fingerprint:r.fingerprint,contractIdentities:r.identityDigest,
 slippageBps:String(r.slippageBps),approval:'No token allowance requested',
 routerCodeHash:LIFI_PINS.Diamond.codeHash,facet:LIFI_PINS.Facet.address,facetCodeHash:LIFI_PINS.Facet.codeHash,
 feeForwarder:LIFI_PINS.FeeForwarder.address,feeForwarderCodeHash:LIFI_PINS.FeeForwarder.codeHash,
 sushiRouter:LIFI_PINS.Sushi.address,sushiRouterCodeHash:LIFI_PINS.Sushi.codeHash,
 executor:LIFI_PINS.Executor.address,executorCodeHash:LIFI_PINS.Executor.codeHash,
 safeExecutor:LIFI_PINS.SafeExecutor.address,safeExecutorCodeHash:LIFI_PINS.SafeExecutor.codeHash,
 identityWarning:'Expected signer pins, not live chain observations. Online preflight must recheck deployed code and selector-to-facet routing; this offline display cannot authenticate current deployment state.',
 warning:'30-minute DriveKey approval window. No on-chain deadline: expiry cannot revoke signed bytes. Output is protected by the signed minimum; pool routing is delegated to the pinned Sushi executor. No token allowance is requested.'};
}
