import {Transaction} from 'ethers';
import {fingerprint,TTL_MS,type TransferRequest} from '../core/protocol';
import type {OfflineVault} from '../offline-signer/vault';
export function robinhoodIsolationRequest(vault:OfflineVault,now=Date.now()):TransferRequest{
 const tx=Transaction.from({type:2,chainId:4663,to:'0x3333333333333333333333333333333333333333',value:1000000000000n,nonce:0,gasLimit:21000,maxFeePerGas:1000000000n,maxPriorityFeePerGas:100000000n});
 const r:TransferRequest={version:2,chainId:4663,type:2,requestId:'00000000-0000-4000-8000-000000000001',deviceId:vault.public.deviceId,createdAt:new Date(now).toISOString(),expiresAt:new Date(now+TTL_MS).toISOString(),from:vault.public.address,to:tx.to!,value:tx.value.toString(),nonce:'0',gasLimit:'21000',maxFeePerGas:'1000000000',maxPriorityFeePerGas:'100000000',unsignedTransaction:tx.unsignedSerialized,fingerprint:''};r.fingerprint=fingerprint(r);return r;
}
