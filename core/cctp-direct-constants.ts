// Finite direct Circle CCTP V2 Standard route. Deployment addresses are not
// runtime authentication; paired current code/state checks remain mandatory.
export const CCTP_DIRECT = Object.freeze({
  ethereumDomain: 0, solanaDomain: 5, ethereumChainId: 1,
  solanaGenesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  ethereumMessenger: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d',
  ethereumTransmitter: '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64',
  ethereumUsdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  solanaMessenger: 'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe',
  solanaTransmitter: 'CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC',
  solanaUsdc: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  systemProgram: '11111111111111111111111111111111',
  finality: 2000, decimals: 6, maxFee: '0', zero32: '0x' + '00'.repeat(32),
});
export const CCTP_DIRECT_TTL = 24 * 60 * 60_000;
export const CCTP_DIRECT_FUNDING_READY = false;
