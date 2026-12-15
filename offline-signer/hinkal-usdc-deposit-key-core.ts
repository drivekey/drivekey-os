// OFFLINE KEY PROCESS ONLY. No provider, RPC, arbitrary calldata or message signing.
import {Transaction,getAddress,getBytes} from 'ethers';
import {verifyHinkalAccount,hinkalAccountId} from '../core/hinkal-account';
import {reviewHinkalUsdcDepositStep,hinkalUsdcDepositUnsignedTransaction,hinkalUsdcDepositApproval,verifyHinkalUsdcDepositResponse} from '../core/hinkal-usdc-deposit-review';
import {hinkalProoflessDepositInterface as hinkalDepositInterface} from '../core/hinkal-proofless-deposit-abi';
import {verifyHinkalDepositCiphertext} from '../core/hinkal-deposit-ciphertext';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession,HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';

export async function signHinkalUsdcDepositStep(input:unknown,accountInput:unknown,vaultInput:unknown,password:string,approvedFingerprint:string){
 const vault=multiVaultSchema.parse(vaultInput),{account}=await verifyHinkalAccount(accountInput),owner=getAddress(vault.public.evmAddress);
 if(account.owner!==owner||account.deviceId!==vault.public.deviceId)throw Error('Load the enrolled receiving wallet to sign its own USDC deposit; separate funding-wallet receiving attestation is not integrated');
 const request=structuredClone(input);let session:Awaited<ReturnType<typeof createHinkalSpendingSession>>|undefined,solSecret:Uint8Array|undefined;
 const review=()=>reviewHinkalUsdcDepositStep(request,{fundingAddress:owner,deviceId:vault.public.deviceId,accountId:hinkalAccountId(account),recipientInfo:(request as any)?.deposit?.recipientInfo});
 const first=await review();if(first.request.fingerprint!==approvedFingerprint)throw Error('USDC deposit approval changed');
 try{
  const keys=await unlockMultiVault(vault,password),storage=Object.getOwnPropertyDescriptor(keys.sol,'_keypair')?.value,secret=storage&&Object.getOwnPropertyDescriptor(storage,'secretKey')?.value;
  if(!(secret instanceof Uint8Array)||secret.length!==64)throw Error('Unsupported decrypted key storage');solSecret=secret;
  if(getAddress(keys.evm.address)!==owner)throw Error('Unlocked deposit wallet differs');
  session=await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)),owner);
  if(JSON.stringify(session.spendingPublicKey)!==JSON.stringify(account.spendingPublicKey))throw Error('USDC private receiving identity differs from this vault');
  const d=hinkalDepositInterface.decodeFunctionData('prooflessDeposit',first.request.deposit.transaction.data);
  await verifyHinkalDepositCiphertext({encrypted:d.onChainEncryptedOutputs[0],recipientInfo:first.request.deposit.recipientInfo,nullifyingKey:session.getNullifyingKey(),spendingPublicKey:session.spendingPublicKey});
  await review();const rawSignedTransaction=await keys.evm.signTransaction(Transaction.from(hinkalUsdcDepositUnsignedTransaction(first.request))),
   approvalSignature=await keys.evm.signMessage(hinkalUsdcDepositApproval(first.request.fingerprint));await review();
  return verifyHinkalUsdcDepositResponse({kind:'drivekey-hinkal-usdc-deposit-response',version:1,requestId:first.request.requestId,deviceId:first.request.deviceId,fingerprint:first.request.fingerprint,
   signedAt:new Date().toISOString(),rawSignedTransaction,transactionHash:Transaction.from(rawSignedTransaction).hash,approvalSignature},first.request);
 }finally{session?.dispose();solSecret?.fill(0);}
}
