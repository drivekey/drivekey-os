// One fixed, nonfinancial receiving-metadata purpose, inside the offline key process.
import {getAddress,getBytes} from 'ethers';
import {hinkalAccountId,verifyHinkalAccount} from '../core/hinkal-account';
import {createControlledRecipientDetails} from '../core/hinkal-controlled-recipient-receiving';
import {usbRecipientBindingBodySchema,usbRecipientBindingMessage,usbRecipientFingerprint,usbRecipientPublicDocumentSHA256,validateUsbRecipientRequest,verifyUsbRecipientExport,type UsbRecipientProvenance} from '../core/hinkal-usb-recipient';
import {multiVaultSchema} from './multi-vault-format';
import {unlockMultiVault} from './multi-vault-primitives';
import {createHinkalSpendingSession,HINKAL_LOGIN_MESSAGE} from './hinkal-spending-key';
export async function exportUsbRecipient(requestInput:unknown,accountInput:unknown,vaultInput:unknown,password:string,fingerprint:string,provenance:UsbRecipientProvenance){
  const request=validateUsbRecipientRequest(requestInput),vault=multiVaultSchema.parse(vaultInput),{account}=await verifyHinkalAccount(accountInput);
  const check=()=>{
    validateUsbRecipientRequest(request);
    if(fingerprint!==usbRecipientFingerprint(request)||request.owner!==getAddress(vault.public.evmAddress)||request.deviceId!==vault.public.deviceId||
      request.solanaAddress!==vault.public.solanaAddress||request.vaultCreatedAt!==vault.public.createdAt||request.publicDocumentSHA256!==usbRecipientPublicDocumentSHA256(vault.public)||
      account.owner!==request.owner||account.deviceId!==request.deviceId||hinkalAccountId(account)!==request.accountId||
      request.runtimeSHA256!==provenance.runtimeSHA256||request.utilitySHA256!==provenance.utilitySHA256)
      throw Error('Exact current-vault receiving approval, account or worker differs.');
  };
  check();let secret:Uint8Array|undefined,session:Awaited<ReturnType<typeof createHinkalSpendingSession>>|undefined;
  try{
    const keys=await unlockMultiVault(vault,password);password='';
    const storage=Object.getOwnPropertyDescriptor(keys.sol,'_keypair')?.value;secret=storage&&Object.getOwnPropertyDescriptor(storage,'secretKey')?.value;
    if(!(secret instanceof Uint8Array)||secret.byteLength!==64)throw Error('Unsupported decrypted key storage.');
    check();if(getAddress(keys.evm.address)!==request.owner||keys.sol.publicKey.toBase58()!==request.solanaAddress)throw Error('Decrypted receiving identity differs.');
    session=await createHinkalSpendingSession(getBytes(await keys.evm.signMessage(HINKAL_LOGIN_MESSAGE)),request.owner);check();
    if(session.spendingPublicKey.some((point,i)=>point!==account.spendingPublicKey[i]))throw Error('Receiving account does not derive from this vault.');
    const details=await createControlledRecipientDetails(session.getNullifyingKey(),session.spendingPublicKey);check();
    const body=usbRecipientBindingBodySchema.parse({kind:'drivekey-hinkal-controlled-recipient-binding',version:2,provenance:'drivekey-linux-offline-usb',role:'recipient',
      session:request.session,requestId:request.requestId,requestFingerprint:fingerprint,owner:request.owner,solanaAddress:request.solanaAddress,deviceId:request.deviceId,
      accountId:request.accountId,chainId:1,keyProfile:request.keyProfile,privateAssets:['ETH','USDC'],spendingPublicKey:session.spendingPublicKey,recipientInfo:details.recipientInfo,
      createdAt:new Date().toISOString(),publicDocumentSHA256:request.publicDocumentSHA256,utilitySHA256:provenance.utilitySHA256,runtimeSHA256:provenance.runtimeSHA256,
      legacyComparison:'no-legacy-binding',oldNotesRecovered:false,financialTransactionsAuthorized:false});
    const result={...body,ownerAttestation:await keys.evm.signMessage(usbRecipientBindingMessage(body))};check();
    return await verifyUsbRecipientExport(result,request,vault.public,account,provenance);
  }finally{password='';session?.dispose();secret?.fill(0);}
}
