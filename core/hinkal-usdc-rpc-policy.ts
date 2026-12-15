import {Interface,ZeroAddress,getAddress} from 'ethers';
import {HINKAL_RELEASE_POLICY} from './hinkal-release-policy';
// Circle's canonical Ethereum mainnet USDC contract. This read/gas policy never sends.
const usdc='0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
export const hinkalUsdcInterface=new Interface(['function decimals() view returns (uint8)','function balanceOf(address) view returns (uint256)',
 'function allowance(address,address) view returns (uint256)','function approve(address,uint256) returns (bool)']);
const target=()=>{if(!HINKAL_RELEASE_POLICY)throw Error('Hinkal policy unavailable');return getAddress(HINKAL_RELEASE_POLICY.payment.hinkalContract);};
export function isHinkalUsdcReadCall(to:string,data:string){
 try{if(getAddress(to)!==usdc)return false;const p=hinkalUsdcInterface.parseTransaction({data});
  if(!p||!['decimals','balanceOf','allowance'].includes(p.name)||hinkalUsdcInterface.encodeFunctionData(p.name,p.args).toLowerCase()!==data.toLowerCase())return false;
  return p.name==='decimals'||getAddress(p.args[0])!==ZeroAddress&&(p.name==='balanceOf'||getAddress(p.args[1])===target());
 }catch{return false;}
}
export function isHinkalUsdcApprovalCall(to:string,value:string,data:string){
 try{if(getAddress(to)!==usdc||BigInt(value)!==0n)return false;const d=hinkalUsdcInterface.decodeFunctionData('approve',data);
  return getAddress(d[0])===target()&&d[1]>=0n&&d[1]<2n**128n&&hinkalUsdcInterface.encodeFunctionData('approve',d).toLowerCase()===data.toLowerCase();
 }catch{return false;}
}
