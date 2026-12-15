import {Interface,ZeroAddress,getAddress,keccak256} from 'ethers';
import {HINKAL_PAYMENT_USDC as USDC} from './hinkal-payment-review';
import type {HinkalLifiRoutePolicy} from './hinkal-lifi-route';
const outerAbi=new Interface(['function swapTokensMultipleV3ERC20ToNative(bytes32,string,string,address,uint256,(address callTo,address approveTo,address sendingAssetId,address receivingAssetId,uint256 fromAmount,bytes callData,bool requiresDeposit)[])']);
const feeAbi=new Interface(['function forwardERC20Fees(address,(address recipient,uint256 amount)[])']);
const sushiAbi=new Interface(['function snwap(address,uint256,address,address,uint256,address,bytes) payable returns(uint256)']);
const NATIVE='0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE',same=(a:string,b:string)=>getAddress(a)===getAddress(b);
const requireThat=(condition:boolean,message:string)=>{if(!condition)throw Error(message);};
function canonical(abi:Interface,name:string,data:string){requireThat(/^0x(?:[0-9a-fA-F]{2})+$/.test(data)&&data.length<=32770,'Invalid reverse route bytes');const d=abi.decodeFunctionData(name,data);requireThat(abi.encodeFunctionData(name,d).toLowerCase()===data.toLowerCase(),'Noncanonical reverse route bytes');return d;}
/** Decode exact public quote structure for review. Policy identities must come
 * from independent provenance; calldata never promotes observed targets to trust.
 * This helper grants neither production preparation nor signing admission. */
function inspectLifiUsdcEthRoute(data:string,expected:{inputUsdc:bigint;minimumGrossEthWei:bigint;maximumLifiFeeBps:number},policy:HinkalLifiRoutePolicy,integrators:readonly string[]){
 requireThat(expected.inputUsdc>0n&&expected.minimumGrossEthWei>0n&&Number.isSafeInteger(expected.maximumLifiFeeBps)&&expected.maximumLifiFeeBps>=0&&expected.maximumLifiFeeBps<=100,'Invalid reverse route bounds');
 requireThat(/^0x[0-9a-fA-F]{8}$/.test(policy.executorSelector),'Invalid reverse executor selector');for(const address of [policy.adapter,policy.diamond,policy.feeForwarder,policy.feeRecipient,policy.sushi,policy.executor])requireThat(getAddress(address)!==ZeroAddress,'Zero reverse policy address');
 const outer=canonical(outerAbi,'swapTokensMultipleV3ERC20ToNative',data);requireThat(integrators.includes(outer[1])&&outer[2]===ZeroAddress,'Unexpected reverse integrator or referrer');requireThat(same(outer[3],policy.adapter)&&outer[4]===expected.minimumGrossEthWei,'Reverse receiver or minimum differs');
 const calls=outer[5];requireThat(calls.length===2,'Unsupported reverse call sequence');const fee=calls[0],swap=calls[1];
 requireThat(same(fee.callTo,policy.feeForwarder)&&same(fee.approveTo,policy.feeForwarder)&&same(fee.sendingAssetId,USDC)&&same(fee.receivingAssetId,USDC)&&fee.fromAmount===expected.inputUsdc&&fee.requiresDeposit===true,'Unexpected reverse fee call');
 const decodedFee=canonical(feeAbi,'forwardERC20Fees',fee.callData),distributions=decodedFee[1];requireThat(same(decodedFee[0],USDC)&&distributions.length===1&&same(distributions[0].recipient,policy.feeRecipient),'Unexpected reverse fee asset or recipient');const feeUsdc:bigint=distributions[0].amount;
 requireThat(feeUsdc>=0n&&feeUsdc<expected.inputUsdc&&feeUsdc*10000n<=expected.inputUsdc*BigInt(expected.maximumLifiFeeBps),'Reverse LI.FI fee exceeds limit');const swapUsdc=expected.inputUsdc-feeUsdc;
 requireThat(same(swap.callTo,policy.sushi)&&same(swap.approveTo,policy.sushi)&&same(swap.sendingAssetId,USDC)&&same(swap.receivingAssetId,ZeroAddress)&&swap.fromAmount===swapUsdc&&swap.requiresDeposit===false,'Unexpected reverse swap call');
 const inner=canonical(sushiAbi,'snwap',swap.callData);requireThat(same(inner[0],USDC)&&inner[1]===swapUsdc&&same(inner[2],policy.diamond)&&same(inner[3],NATIVE)&&inner[4]>=expected.minimumGrossEthWei&&same(inner[5],policy.executor),'Reverse Sushi asset, amount, recipient, minimum or executor differs');requireThat(inner[6].slice(0,10).toLowerCase()===policy.executorSelector.toLowerCase(),'Unaccepted reverse executor function');
 return{transactionId:String(outer[0]),integratorLabel:String(outer[1]),inputUsdc:expected.inputUsdc.toString(),lifiFeeUsdc:feeUsdc.toString(),swapUsdc:swapUsdc.toString(),minimumGrossEthWei:expected.minimumGrossEthWei.toString(),receiver:getAddress(policy.adapter),executor:getAddress(policy.executor),executorPayloadHash:keccak256(inner[6]),calldataHash:keccak256(data),
  executorInternalsDecoded:false as const,codeIdentityVerified:false as const,productionPreparationEnabled:false as const,spendingAuthorized:false as const};
}

export function inspectHinkalLifiUsdcEthRoute(data:string,expected:{inputUsdc:bigint;minimumGrossEthWei:bigint;maximumLifiFeeBps:number},policy:HinkalLifiRoutePolicy){return inspectLifiUsdcEthRoute(data,expected,policy,['hinkal','lifi-api']);}
export function inspectPublicLifiUsdcEthRoute(data:string,expected:{inputUsdc:bigint;minimumGrossEthWei:bigint;maximumLifiFeeBps:number},policy:HinkalLifiRoutePolicy){return inspectLifiUsdcEthRoute(data,expected,policy,['drivekey','lifi-api']);}
