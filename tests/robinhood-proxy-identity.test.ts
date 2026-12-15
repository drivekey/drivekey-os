import {describe,it,expect} from 'vitest';
import {checkKnownRobinhoodProxy,verifyRobinhoodWethIdentity,ROBINHOOD_WETH_IDENTITY as pin} from '../core/robinhood-proxy-identity';
import type {Rpc} from '../core/protocol';
describe('known Robinhood WETH implementation identity prerequisite',()=>{
 it('accepts only the observed proxy and implementation identity tuple',()=>{
  expect(()=>verifyRobinhoodWethIdentity(pin.proxyCodeHash,pin.implementation,pin.implementationCodeHash)).not.toThrow();
 });
 it.each(['proxy','address','implementation'])('rejects changed %s despite unchanged transfer behavior',field=>{
  expect(()=>verifyRobinhoodWethIdentity(field==='proxy'?'0x'+'00'.repeat(32):pin.proxyCodeHash,field==='address'?'0x'+'11'.repeat(20):pin.implementation,field==='implementation'?'0x'+'22'.repeat(32):pin.implementationCodeHash)).toThrow('changed');
 });
 it('does not certify arbitrary contracts as known proxies',async()=>{
  const rpc:Rpc=async()=>{throw Error('Unexpected RPC');};
  expect(await checkKnownRobinhoodProxy(rpc,'0x'+'11'.repeat(20))).toBeNull();
 });
 it('rejects wrong chain before reading proxy code',async()=>{
  await expect(checkKnownRobinhoodProxy(async()=> '0x1',pin.token)).rejects.toThrow('network');
 });
 it('rejects missing pinned block evidence',async()=>{
  const rpc:Rpc=async m=>m==='eth_chainId'?'0x1237':{number:'0x1'};
  await expect(checkKnownRobinhoodProxy(rpc,pin.token)).rejects.toThrow('block');
 });
 it('rejects malformed implementation storage and pins every state read',async()=>{
  const rpc:Rpc=async(m,p=[])=>{
   if(m==='eth_chainId')return '0x1237';
   if(m==='eth_getBlockByNumber')return {number:'0x12',hash:'0x'+'33'.repeat(32)};
   expect(p.at(-1)).toBe('0x12');
   return m==='eth_getStorageAt'?'0x'+'ff'.repeat(32):'0x6000';
  };
  await expect(checkKnownRobinhoodProxy(rpc,pin.token)).rejects.toThrow('slot');
 });
});
