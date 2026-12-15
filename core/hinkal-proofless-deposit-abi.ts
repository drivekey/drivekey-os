import {Interface} from 'ethers';
// Data-only ABI for independently reviewing offline proofless-deposit calldata.
export const hinkalProoflessDepositInterface=new Interface([
 'function prooflessDeposit(address[] erc20Addresses,uint256[] amounts,tuple(uint256 H0x,uint256 H0y,uint256 H1x,uint256 H1y,uint256 stealthAddress)[] stealthAddressStructures,bytes[] onChainEncryptedOutputs,bool createBlockedUtxos,string orderId) payable',
]);
