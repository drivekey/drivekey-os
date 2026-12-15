import type {HinkalPaymentPolicy} from './hinkal-payment-review';
import type {HinkalSwapPolicy} from './hinkal-swap-review';
export type HinkalReleasePolicy = {payment: HinkalPaymentPolicy; swap: HinkalSwapPolicy};
// User accepted the published-provider-key / pinned-code pilot trust model.
// This enables candidate validation, not funded-pilot or signed-release approval.
// Never selected by USB contents, a web form or environment-variable override.
export const HINKAL_RELEASE_POLICY: HinkalReleasePolicy | null = Object.freeze({
  payment: Object.freeze({enclaveSigner: '0x655C3Aa937530E06A336458D1CF168d297B597A2',
    hinkalContract: '0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4',
    allowedRelays: Object.freeze(['0xE6bDF21Ecd55358aF595D3f5Eea912A8e82ECA5e', '0xB8D5E90d8Baf0650e5b9D6bb988c6dd206F4BaaD'])}),
  swap: Object.freeze({enclaveSigner: '0x655C3Aa937530E06A336458D1CF168d297B597A2',
    hinkalContract: '0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4', maximumVariableFeeBps: 35,
    allowedRelays: Object.freeze(['0xE6bDF21Ecd55358aF595D3f5Eea912A8e82ECA5e', '0xB8D5E90d8Baf0650e5b9D6bb988c6dd206F4BaaD']),
    route: Object.freeze({adapter: '0xfF0b792E9833B8aFb8BDE1f6695717e1A87968A3', diamond: '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE',
      feeForwarder: '0xDe2b920506EE931a6A2ABDF566526220214FBbAE', feeRecipient: '0xc06ebbefd94032b85424d51906e2a335efae264b',
      sushi: '0xAC4c6e212A361c968F1725b4d055b47E63F80b75', executor: '0xB36599414542F6630d411485d968f25592cA9091', executorSelector: '0x01a8a270'})}),
});
