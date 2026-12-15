"""Display/approval checks for Robinhood Chain transfers; cryptographic validation remains in isolated workers."""
import datetime as dt
import re

NETWORK = 'Robinhood Chain / chain 4663'
# The two pinned proxy tokens: (contract, decimals, proxy code hash, implementation, implementation code hash).
TOKENS = {
    'WETH': ('0x0bd7d308f8e1639fab988df18a8011f41eacad73', 18, '0x5706be52f64875fee65a2cec0d80e47a23d8793cbe85d214b48445e2d05f5353',
             '0xc6b81b429797e0f555440b70cd99e032d7ae947e', '0xbe1295f37be34ffe03ad779bda0ef278907e1856b51a3be2f35ee541d75d4650'),
    'USDG': ('0x5fc5360d0400a0fd4f2af552add042d716f1d168', 6, '0x864cc9ad53b338b82da1f7cab85ab0b3d5c8861acb422b6fec63cf36234f36a6',
             '0x68184c449e1a8f34fa18d289737129fd27b66f8f', '0x3a551ac5c744af57e68a1d1431ac403c0f516ffd7d224a75746aee11fc4f3baf'),
}
COMMON_KEYS = frozenset(('action network from recipient asset tokenContract amount baseUnits gasLimit maximumFeePerGasWei '
                         'maximumPriorityFeePerGasWei maximumFee nonce deadlineUTC fingerprint warning').split())
NATIVE_KEYS = COMMON_KEYS | {'maximumDebit'}
TOKEN_KEYS = COMMON_KEYS | {'proxyCodeHash', 'implementation', 'implementationCodeHash', 'identityWarning'}
MAX_FEE_WEI = 10 ** 15
LABELS = {'recipient': 'Recipient', 'asset': 'Asset', 'amount': 'Amount', 'maximumFee': 'Maximum network fee', 'maximumDebit': 'Maximum total debit',
          'from': 'Sender', 'network': 'Network', 'tokenContract': 'Token contract', 'baseUnits': 'Amount (base units)', 'gasLimit': 'Gas limit',
          'maximumFeePerGasWei': 'Maximum gas price (wei)', 'maximumPriorityFeePerGasWei': 'Maximum priority fee per gas (wei)',
          'deadlineUTC': 'Deadline (UTC)', 'proxyCodeHash': 'Token proxy code hash', 'implementation': 'Token implementation',
          'implementationCodeHash': 'Token implementation code hash', 'identityWarning': 'Token identity', 'nonce': 'Nonce',
          'fingerprint': 'Fingerprint', 'warning': 'Warning', 'action': 'Action'}


def displayed_units(value, asset, decimals):
    match = re.fullmatch(r'(0|[1-9][0-9]{0,59})(?:\.([0-9]{1,' + str(decimals) + r'}))? ' + asset, value)
    if match is None:
        raise ValueError('Exact displayed amount required')
    return int(match[1]) * 10 ** decimals + int((match[2] or '').ljust(decimals, '0'))


def valid_robinhood_terms_review(review, now=None):
    """The signer's full review, with nothing missing and nothing extra. A display gate only: the isolated
    worker still verifies the raw request, the pins, the fingerprint, the backup and the signed bytes."""
    if not isinstance(review, dict) or any(not isinstance(k, str) or not isinstance(v, str) or not 0 < len(v) <= 2048 for k, v in review.items()):
        return False
    asset = review.get('asset')
    if asset not in ('ETH', 'WETH', 'USDG') or set(review) != (NATIVE_KEYS if asset == 'ETH' else TOKEN_KEYS):
        return False
    if review['network'] != NETWORK or review['action'] != 'payment':
        return False
    try:
        if not re.fullmatch(r'0x[0-9a-f]{64}', review['fingerprint']): return False
        for key in ('from', 'recipient'):
            if not re.fullmatch(r'0x[0-9a-fA-F]{40}', review[key]) or int(review[key], 16) == 0: return False
        if review['from'].lower() == review['recipient'].lower(): return False
        for key in ('gasLimit', 'maximumFeePerGasWei', 'maximumPriorityFeePerGasWei', 'nonce', 'baseUnits'):
            if not re.fullmatch(r'0|[1-9][0-9]{0,77}', review[key]): return False
        gas, fee, tip, units = (int(review[key]) for key in ('gasLimit', 'maximumFeePerGasWei', 'maximumPriorityFeePerGasWei', 'baseUnits'))
        if not 21000 <= gas <= 2000000 or fee <= 0 or tip > fee or gas * fee > MAX_FEE_WEI or units <= 0 or int(review['nonce']) > 4294967295:
            return False
        if displayed_units(review['maximumFee'], 'ETH', 18) != gas * fee: return False
        expires = dt.datetime.fromisoformat(review['deadlineUTC'].replace('Z', '+00:00'))
        current = now or dt.datetime.now(dt.timezone.utc)
        if expires.tzinfo is None or not current < expires <= current + dt.timedelta(minutes=30): return False
        if asset == 'ETH':
            return (review['tokenContract'] == 'Native ETH' and displayed_units(review['amount'], 'ETH', 18) == units
                    and displayed_units(review['maximumDebit'], 'ETH', 18) == units + gas * fee)
        token, decimals, proxy_hash, implementation, implementation_hash = TOKENS[asset]
        return (review['tokenContract'].lower() == token and review['recipient'].lower() != token and displayed_units(review['amount'], asset, decimals) == units
                and review['proxyCodeHash'] == proxy_hash and review['implementation'] == implementation and review['implementationCodeHash'] == implementation_hash)
    except (ValueError, TypeError, KeyError):
        return False


EXPIRED_TEXT = 'Request expired. Prepare a fresh request online. No signed file was written.'


def robinhood_expired_notice(inspection):
    """The fixed sentence for a request the signer reports as expired, else None. Nothing from the request is shown."""
    if isinstance(inspection, dict) and inspection.get('state') == 'expired' and inspection.get('canSign') is not True:
        return EXPIRED_TEXT
    return None


def robinhood_review_rows(review):
    """Presentation only: the terms a person checks first, then every other exact field."""
    priority = ('recipient', 'asset', 'amount', 'maximumFee', 'maximumDebit', 'network')
    keys = [key for key in priority if key in review] + [key for key in review if key not in priority]
    return [(key, LABELS.get(key, key), review[key]) for key in keys]


def robinhood_sign_payload(review, password, now=None):
    if not valid_robinhood_terms_review(review, now):
        raise ValueError('Review changed or expired; approve a fresh request.')
    if not isinstance(password, str) or not 0 < len(password) <= 256:
        raise ValueError('Vault passphrase required.')
    return {'scope': 'robinhood-transfer', 'action': 'sign', 'fingerprint': review['fingerprint'], 'consent': True, 'password': password}
