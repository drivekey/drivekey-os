import {inspectHinkalSwapTerms,reviewHinkalEthUsdcSwap,type HinkalSwapPolicy} from './hinkal-swap-review';
import {inspectHinkalReverseSwapTerms,reviewHinkalUsdcEthSwap} from './hinkal-reverse-swap-review';
import {inspectHinkalSupportedEnvelope} from './hinkal-supported-envelope';
import {inspectHinkalSelectedGross} from './hinkal-selected-gross';
export function inspectHinkalPrivateSwapTerms(args:{intent:unknown;expectedRequest:unknown;policy:HinkalSwapPolicy;nowMs?:number}){
 if((args.intent as {kind?:unknown})?.kind==='hinkal-usdc-eth-swap-review'){const t=inspectHinkalReverseSwapTerms(args);return{...t,direction:'usdc-eth' as const,inputDecimals:6,inputAsset:'USDC' as const,outputDecimals:18,outputAsset:'ETH' as const,lifiFeeInputUnits:t.route.lifiFeeUsdc};}
 const t=inspectHinkalSwapTerms(args);return{...t,direction:'eth-usdc' as const,inputDecimals:18,inputAsset:'ETH' as const,outputDecimals:6,outputAsset:'USDC' as const,lifiFeeInputUnits:t.route.lifiFeeWei};
}
export function reviewHinkalPrivateSwap(args:Parameters<typeof reviewHinkalEthUsdcSwap>[0]){return(args.intent as{kind?:unknown})?.kind==='hinkal-usdc-eth-swap-review'?reviewHinkalUsdcEthSwap(args):reviewHinkalEthUsdcSwap(args);}
export function inspectHinkalPrivateSwapSelectedGross(args:Parameters<typeof inspectHinkalPrivateSwapTerms>[0]&{envelope:string}){
 const terms=inspectHinkalPrivateSwapTerms(args),prepared=inspectHinkalSupportedEnvelope('swap',{...args,acceptedEnclaveSigner:args.policy.enclaveSigner}).response;
 return{terms,prepared,gross:inspectHinkalSelectedGross(prepared,0,terms.debit,terms.intent)};
}
/** Arithmetic bound only, never request validation or authority. The trusted
 * consumer must first authenticate the fixed exact input-funded action and
 * separately verify effects/no extra controlled-wallet outflows at settlement.
 * An opaque executor's pool fees are not assumed zero or claimed measured. */
export function hinkalPrivateSwapInputFeeBound(input:{signedInputDebitUnits:string;flatFeeUnits:string;lifiInputFeeUnits:string;outputVariableFeeBps:string}){
 const unit=(v:string)=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,77})$/.test(v))throw Error('Bounded canonical input fee units required.');return BigInt(v);};
 const debit=unit(input.signedInputDebitUnits),known=unit(input.flatFeeUnits)+unit(input.lifiInputFeeUnits);
 if(debit<=0n||known>debit||input.outputVariableFeeBps!=='0')throw Error('Exact positive input-funded liability and zero output fee required.');
 return{knownFoldedInputFeeUnits:known.toString(),maximumInputFundedFeeUnits:debit.toString(),basis:'entire-signed-public-input-debit' as const,embeddedPoolFeesMeasured:false as const};
}
