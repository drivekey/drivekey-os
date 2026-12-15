// OFFLINE KEY PROCESS ONLY. No RPC/provider, policy override or arbitrary signing.
import {Transaction,getAddress,getBytes} from 'ethers';
import {verifyHinkalAccount,hinkalAccountId,hinkalAccountSchema} from '../core/hinkal-account';
import {parseHinkalEthDepositStep,reviewHinkalEthDepositStep,hinkalEthDepositUnsignedTransaction,hinkalEthDepositApproval,verifyHinkalEthDepositResponse} from '../core/hinkal-eth-deposit-review';
import {hinkalProoflessDepositInterface as abi} from '../core/hinkal-proofless-deposit-abi';
import {verifyHinkalDepositCiphertext} from '../core/hinkal-deposit-ciphertext';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession,HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';
export async function signHinkalEthDepositStep(input:unknown,accountInput:unknown,vaultInput:unknown,password:string,approvedFingerprint:string){
 const request=parseHinkalEthDepositStep(input),accountSnapshot=hinkalAccountSchema.parse(accountInput),vault=multiVaultSchema.parse(vaultInput),{account}=await verifyHinkalAccount(accountSnapshot),owner=getAddress(vault.public.evmAddress);
 if(account.owner!==owner||account.deviceId!==vault.public.deviceId||request.transaction.from!==owner)throw Error('Load the same enrolled ETH funding and receiving wallet');
 const review=()=>reviewHinkalEthDepositStep(request,{fundingAddress:owner,deviceId:vault.public.deviceId,accountId:hinkalAccountId(account)}),first=await review();if(first.request.fingerprint!==approvedFingerprint)throw Error('ETH deposit approval changed');
 let session:Awaited<ReturnType<typeof createHinkalSpendingSession>>|undefined,solSecret:Uint8Array|undefined;
 try{
  const keys=await unlockMultiVault(vault,password),storage=Object.getOwnPropertyDescriptor(keys.sol,'_keypair')?.value,secret=storage&&Object.getOwnPropertyDescriptor(storage,'secretKey')?.value;if(!(secret instanceof Uint8Array)||secret.length!==64)throw Error('Unsupported decrypted key storage');solSecret=secret;
  if(getAddress(keys.evm.address)!==owner)throw Error('Unlocked ETH deposit wallet differs');await review();session=await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)),owner);
  if(JSON.stringify(session.spendingPublicKey)!==JSON.stringify(account.spendingPublicKey))throw Error('ETH receiving spending identity differs from vault');const d=abi.decodeFunctionData('prooflessDeposit',request.deposit.transaction.data);
  await verifyHinkalDepositCiphertext({encrypted:d.onChainEncryptedOutputs[0],recipientInfo:request.deposit.recipientInfo,nullifyingKey:session.getNullifyingKey(),spendingPublicKey:session.spendingPublicKey});await review();
  const rawSignedTransaction=await keys.evm.signTransaction(Transaction.from(hinkalEthDepositUnsignedTransaction(request))),approvalSignature=await keys.evm.signMessage(hinkalEthDepositApproval(request.fingerprint));await review();
  return verifyHinkalEthDepositResponse({kind:'drivekey-hinkal-eth-deposit-response',version:1,requestId:request.requestId,deviceId:request.deviceId,fingerprint:request.fingerprint,signedAt:new Date().toISOString(),rawSignedTransaction,transactionHash:Transaction.from(rawSignedTransaction).hash,approvalSignature},request);
 }finally{session?.dispose();solSecret?.fill(0);}
}
