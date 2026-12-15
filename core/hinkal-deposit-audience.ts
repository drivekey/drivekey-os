import {z} from 'zod';
import {getAddress} from 'ethers';

// These are the existing disposable offline-VM wallets. They must never be
// funded on mainnet. A local observation cannot opt an owner wallet out of the
// production paired-reader rules or grant an Original admission.
const ownedForkWallets=new Set(['0xfc9e952808d9251a3b1f1ea6988873c79a2e68b4','0x73cdec182d40b78ba876292324972acde98df621','0x67e9e8717d499d9f3dcdF066c7ea63647af3fa16'].map(a=>a.toLowerCase()));
const localHash=z.string().regex(/^0x[0-9a-f]{64}$/),localQuantity=z.string().regex(/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/);
export const hinkalDepositForkSchema=z.object({kind:z.literal('owned-mainnet-fork'),sessionId:z.string().uuid(),upstreamAnchor:z.object({number:localQuantity,hash:localHash}).strict(),mainnetAuthority:z.literal(false)}).strict();
export type HinkalDepositFork=z.infer<typeof hinkalDepositForkSchema>;
export const hinkalDepositReaderIdentitiesSchema=z.union([z.tuple([z.string().min(1).max(256),z.string().min(1).max(256)]),z.tuple([z.string().min(1).max(256)])]);
export function assertHinkalDepositPreparationAudience(owner:string,observation:{readerIdentities:readonly string[];fork?:HinkalDepositFork}){
  const ids=observation.readerIdentities;
  if(observation.fork){const fork=hinkalDepositForkSchema.parse(observation.fork);if(!ownedForkWallets.has(getAddress(owner).toLowerCase())||ids.length!==1||ids[0]!=='owned-anvil/'+fork.sessionId)throw Error('Exact disposable VM wallet and single owned-fork reader required.');return 'owned-mainnet-fork' as const;}
  if(ids.length!==2||!ids[0]||!ids[1]||ids[0]===ids[1]||ids.some(id=>id.startsWith('owned-anvil/')))throw Error('Two production Hinkal preparation readers required.');
  return 'ethereum-mainnet' as const;
}

