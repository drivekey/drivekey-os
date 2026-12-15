"""Structural display gate only; fixed isolated workers verify every byte."""
import datetime as dt
import re

USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
MESSENGER = '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d'
TRANSMITTER = '0x81d40f21f12a8f0e3252bccb954d722d4c464b64'
MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
SOL_MESSENGER = 'CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe'
SOL_TRANSMITTER = 'CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC'
TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'

def _evm(value):
    return isinstance(value, str) and re.fullmatch(r'0x[0-9a-fA-F]{40}', value) and int(value, 16) != 0

def _sol(value):
    return isinstance(value, str) and re.fullmatch(r'[1-9A-HJ-NP-Za-km-z]{32,44}', value) and value != '1' * 32

def _uint(value, maximum=2**64-1):
    return isinstance(value, str) and re.fullmatch(r'0|[1-9][0-9]{0,77}', value) and int(value) <= maximum

def valid_cctp_terms_review(review, auxiliary=False):
    try:
        return _valid_cctp_terms_review(review, auxiliary)
    except (TypeError, ValueError, KeyError, OverflowError):
        return False

def _valid_cctp_terms_review(review, auxiliary=False):
    if not isinstance(review, dict) or len(review) > 64:
        return False
    for key, value in review.items():
        if not isinstance(key, str) or len(key) > 80 or type(value) not in (str, int, bool):
            return False
        if isinstance(value, str) and not 0 < len(value) <= 4096 or type(value) is int and not 0 <= value < 2**64:
            return False
    if not re.fullmatch(r'0x[0-9a-f]{64}', review.get('fingerprint', '')):
        return False
    try:
        expires = dt.datetime.fromisoformat(review['expiresAt'].replace('Z', '+00:00'))
        now = dt.datetime.now(dt.timezone.utc)
        if expires.tzinfo is None or not now < expires <= now + dt.timedelta(days=1, minutes=1):
            return False
    except (ValueError, TypeError, KeyError, AttributeError):
        return False
    ids = ('routeId', 'burnRequestId') if auxiliary else ('routeId', 'requestId')
    if any(not re.fullmatch(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}', review.get(key, '')) for key in ids):
        return False
    if auxiliary:
        return review.get('operation') == 'Derive public CCTP MessageSent account' and review.get('financialTransactionSigned') is False and _sol(review.get('source')) and _evm(review.get('eventualRecipient')) and _uint(review.get('eventualCanonicalUsdcBaseUnits')) and int(review['eventualCanonicalUsdcBaseUnits']) > 0
    action, network = review.get('operation'), review.get('network')
    if action not in ('approval', 'revoke', 'burn', 'receive') or network not in ('ethereum', 'solana'):
        return False
    if review.get('asset') != 'USDC' or review.get('decimals') != 6 or review.get('minimumFinality') != 2000 or review.get('destinationCaller') != 'zero' or review.get('protocolMaximumFeeBaseUnits') != '0' or review.get('chainRootAuthenticated') is not False or review.get('fundingReady') is not False:
        return False
    if not _uint(review.get('canonicalUsdcBaseUnits')) or int(review['canonicalUsdcBaseUnits']) <= 0:
        return False
    source_ethereum = (network == 'solana') if action == 'receive' else (network == 'ethereum')
    if review.get('sourceChain') != ('Ethereum mainnet / domain 0' if source_ethereum else 'Solana mainnet / domain 5') or review.get('destinationChain') != ('Solana mainnet / domain 5' if source_ethereum else 'Ethereum mainnet / domain 0'):
        return False
    if not (_evm(review.get('sourceOwner')) if source_ethereum else _sol(review.get('sourceOwner'))) or not (_sol(review.get('recipientOwner')) if source_ethereum else _evm(review.get('recipientOwner'))):
        return False
    if not (_sol(review.get('recipientTokenAccount')) if source_ethereum else review.get('recipientTokenAccount') == review.get('recipientOwner')):
        return False
    if action == 'receive':
        if not re.fullmatch(r'0x[0-9a-f]{64}', review.get('circleNonce', '')) or int(review['circleNonce'], 16) == 0 or not re.fullmatch(r'0x[0-9a-f]{64}', review.get('circleMessageHash', '')) or not _uint(review.get('attesterThreshold'), 32) or int(review['attesterThreshold']) == 0:
            return False
        if any(not _evm(address) for address in review.get('enabledAttesters', '').split(', ')):
            return False
    if network == 'ethereum':
        expected = USDC if action in ('approval', 'revoke') else MESSENGER if action == 'burn' else TRANSMITTER
        if review.get('chainId') != 1 or review.get('canonicalToken', '').lower() != USDC or review.get('transactionTo', '').lower() != expected or review.get('transactionValueWei') != '0' or not _evm(review.get('signer')):
            return False
        for key in ('transactionNonce', 'gasLimit', 'maximumFeePerGasWei', 'maximumPriorityFeePerGasWei', 'maximumNetworkFeeWei', 'approvedAmountBaseUnits'):
            if not _uint(review.get(key), 2**128-1):
                return False
        if not 21000 <= int(review['gasLimit']) <= 2000000 or int(review['maximumFeePerGasWei']) <= 0 or int(review['maximumPriorityFeePerGasWei']) > int(review['maximumFeePerGasWei']) or int(review['maximumNetworkFeeWei']) != int(review['gasLimit']) * int(review['maximumFeePerGasWei']):
            return False
        if review['approvedAmountBaseUnits'] != (review['canonicalUsdcBaseUnits'] if action == 'approval' else '0') or review.get('approvedSpender', '').lower() != (MESSENGER if action in ('approval', 'revoke') else 'no new token permission'):
            return False
    else:
        if action not in ('burn', 'receive') or review.get('genesisHash') != GENESIS or review.get('canonicalToken') != MINT or review.get('tokenProgram') != TOKEN_PROGRAM or review.get('messengerProgram') != SOL_MESSENGER or review.get('transmitterProgram') != SOL_TRANSMITTER or review.get('transactionVersion') != 1:
            return False
        if not all(_sol(review.get(key)) for key in ('signer', 'nonceAccount', 'nonceValue', 'nonceAuthority')) or review['signer'] != review['nonceAuthority']:
            return False
        if action == 'burn' and not _sol(review.get('eventAccount')) or action == 'receive' and not _sol(review.get('configuredFeeRecipient')):
            return False
        if any(not _uint(review.get(key)) for key in ('maximumNetworkFeeLamports', 'priorityFeeLamports', 'maximumRentLamports')):
            return False
        if int(review['maximumNetworkFeeLamports']) < (10000 if action == 'burn' else 5000) + int(review['priorityFeeLamports']):
            return False
        if type(review.get('computeUnitLimit')) is not int or not 1 <= review['computeUnitLimit'] <= 1400000 or type(review.get('loadedAccountsDataSizeLimit')) is not int or not 32768 <= review['loadedAccountsDataSizeLimit'] <= 16777216:
            return False
    return bool(review.get('warning'))
