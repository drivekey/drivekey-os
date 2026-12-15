// ABI order pinned to SDK 0.3.17 shared-deploy-data-evm and CircomData.sol.
// Keep data-only consumers independent of signing/verification runtimes.
export const HINKAL_STEALTH_ABI='tuple(uint256 H0x,uint256 H0y,uint256 H1x,uint256 H1y,uint256 stealthAddress)';
const stealth=HINKAL_STEALTH_ABI;
const dataType=`tuple(uint256 rootHashHinkal,uint256 rootHashHinkalIndex,address[] erc20TokenAddresses,int256[] amountChanges,uint256[][] inputNullifiers,uint256[][] outCommitments,bytes[][] encryptedOutputs,bytes onChainEncryptedOutput,bool[] onChainCreation,int256[] slippageValues,tuple(address feeToken,uint256 flatFee,uint256 variableRate) feeStructure,${stealth} stealthAddressStructure,uint256 timeStamp,uint256 calldataHash,uint256 emporiumMessage,uint16 publicSignalCount,address relay,tuple(address externalAddress,uint256 externalActionId,bytes externalActionMetadata) externalActionData,tuple(address preHookContract,address postHookContract,bytes preHookMetadata,bytes postHookMetadata) hookData,address originalSender,bytes extraData)`;
export const HINKAL_EXECUTION_ABI=[
  `function transact(uint256[2] a,uint256[2][2] b,uint256[2] c,tuple(uint16 tokenNumber,uint16 nullifierAmount,uint16 outputAmount) dimensions,${dataType} circomData) payable`,
  'event Nullified(uint256 nullifier)','event NewCommitment(uint256 commitment,int256 index,bytes encryptedOutput)','event BlockedUtxosCreated()',
] as const;
