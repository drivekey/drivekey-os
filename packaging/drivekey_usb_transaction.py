"""Display/approval checks; cryptographic validation remains in isolated workers."""
import datetime as dt
import re


def public_review_rows(review):
    """Presentation only: prioritize exact human-review terms; retain every field."""
    priority = ('recipient', 'asset', 'inputAsset', 'amount', 'outputAsset', 'minimumReceived',
                'maximumFee', 'maximumFeeETH', 'maximumGas', 'providerFee', 'maximumTotal')
    labels = {'recipient': 'Recipient', 'asset': 'Asset', 'inputAsset': 'Input asset', 'amount': 'Amount',
              'outputAsset': 'Output asset', 'minimumReceived': 'Minimum received',
              'estimatedReceived': 'Estimated received', 'maximumFee': 'Maximum network fee',
              'maximumFeeETH': 'Maximum network fee (ETH)', 'maximumGas': 'Maximum network fee',
              'providerFee': 'Provider fee', 'maximumTotal': 'Maximum total', 'from': 'Sender',
              'baseUnits': 'Amount (base units)', 'outputBaseUnits': 'Output amount (base units)',
              'gasLimit': 'Gas limit', 'maximumFeePerGasWei': 'Maximum gas price (wei)',
              'maxFeePerGasWei': 'Maximum gas price (wei)',
              'maximumPriorityFeePerGasWei': 'Maximum priority fee per gas (wei)',
              'maxPriorityFeePerGasWei': 'Maximum priority fee per gas (wei)',
              'deadlineUTC': 'Deadline (UTC)', 'approvalExpiresUTC': 'Approval expiry (UTC)',
              'expiresAt': 'Expiry (UTC)', 'slippageBps': 'Slippage (basis points)',
              'approvedSpender': 'Approved spender', 'tokenContract': 'Input token contract',
              'outputContract': 'Output token contract', 'contractIdentities': 'Contract identities'}
    keys = [key for key in priority if key in review] + [key for key in review if key not in priority]
    rows = []
    for key in keys:
        words = re.sub(r'(?<=[a-z0-9])(?=[A-Z])', ' ', key)
        label = labels.get(key, words[:1].upper() + words[1:])
        rows.append((key, label, review[key]))
    return rows


WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'
USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
ROUTER = '0xe592427a0aece92de3edee1f18e0157c05861564'
LIFI_IDENTITIES = {
    'router': ('0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae', '0x828f8a0694bfba25c80a406283f149d701cdc944acbbc18b57315cf157db9220'),
    'facet': ('0x02db8a1c2170aee6cd17715ecd1c567c9b296e2c', '0xe014807aa0af9c5f735ccb002e1a54ae9152986b5f17143ba7c0c52899545040'),
    'feeForwarder': ('0xde2b920506ee931a6a2abdf566526220214fbbae', '0x99a76627aece8903612e0246c10f13a46e511a0a074d9a4e68987a28c78ebd52'),
    'sushiRouter': ('0xac4c6e212a361c968f1725b4d055b47e63f80b75', '0x0f03d21210d372bcd652717df8057c8bf40d1b4fcc4db49614de1e56be80db51'),
    'executor': ('0xb36599414542f6630d411485d968f25592ca9091', '0xfd8f99600f5116c93bb79d5f766d30168f25aa396798519f596a23119558e977'),
    'safeExecutor': ('0xad27827c312cd5e71311d68e180a9872d42de23d', '0x67dbb96e562812cb3d1fea1468574a66029a602ff944088f1c66c33c104bb595'),
}
LIFI_REVIEW_KEYS = frozenset(('action network requiredSigner provider from recipient amount minimumReceived estimatedReceived outputContract providerFee maximumGas maximumTotal router nonce gasLimit maxFeePerGasWei maxPriorityFeePerGasWei expiresAt fingerprint contractIdentities slippageBps approval routerCodeHash facet facetCodeHash feeForwarder feeForwarderCodeHash sushiRouter sushiRouterCodeHash executor executorCodeHash safeExecutor safeExecutorCodeHash identityWarning warning').split())


def displayed_units(value, asset, suffix=''):
    precision = 18 if asset == 'ETH' else 6
    match = re.fullmatch(r'(0|[1-9][0-9]{0,38})(?:\.([0-9]{1,' + str(precision) + r'}))? ' + asset + re.escape(suffix), value)
    if match is None:
        raise ValueError('Exact displayed token amount required')
    return int(match[1]) * 10 ** precision + int((match[2] or '').ljust(precision, '0'))


def valid_lifi_v10_review(review, now=None):
    # These are the current isolated worker's full review fields. Nothing is
    # dropped or translated before the desktop renders every value. This is a
    # display gate; the isolated worker still verifies the raw request/pins,
    # fingerprint, backup and signed transaction independently.
    if set(review) != LIFI_REVIEW_KEYS or review['network'] != 'Ethereum mainnet · chain 1' or review['requiredSigner'] != 'LI.FI Ethereum approval version 10' or review['provider'] != 'LI.FI / Sushi':
        return False
    try:
        for key in ('from', 'recipient'):
            if not re.fullmatch(r'0x[0-9a-fA-F]{40}', review[key]) or int(review[key], 16) == 0:
                return False
        for key in ('fingerprint', 'contractIdentities'):
            if not re.fullmatch(r'0x[0-9a-f]{64}', review[key]): return False
        for key, (address, code_hash) in LIFI_IDENTITIES.items():
            if review[key].lower() != address or review[key + 'CodeHash'] != code_hash: return False
        for key in ('gasLimit', 'maxFeePerGasWei', 'maxPriorityFeePerGasWei', 'nonce', 'slippageBps'):
            if not re.fullmatch(r'0|[1-9][0-9]{0,77}', review[key]): return False
        gas, fee, tip = (int(review[key]) for key in ('gasLimit', 'maxFeePerGasWei', 'maxPriorityFeePerGasWei'))
        if not 21000 <= gas <= 1000000 or not 0 <= tip <= fee or fee == 0 or gas * fee > 10 ** 15 or int(review['nonce']) > 4294967295:
            return False
        if displayed_units(review['maximumGas'], 'ETH', ' (additional)') != gas * fee: return False
        expires = dt.datetime.fromisoformat(review['expiresAt'].replace('Z', '+00:00'))
        current = now or dt.datetime.now(dt.timezone.utc)
        if expires.tzinfo is None or not current < expires <= current + dt.timedelta(minutes=30): return False
        permission = review['action'] == 'approval'
        if permission:
            amount = displayed_units(review['amount'], 'USDC')
            return amount <= 5000000 and review['recipient'].lower() == LIFI_IDENTITIES['router'][0] and review['minimumReceived'] == review['estimatedReceived'] == 'No swap' and review['outputContract'] == 'Not applicable' and displayed_units(review['providerFee'], 'USDC', ' (included)') == 0 and review['slippageBps'] == '0' and review['maximumTotal'] == 'No token transfer; gas paid in ETH' and review['approval'] == ('Revoke USDC allowance' if amount == 0 else 'Set exact USDC allowance')
        if review['action'] != 'swap' or review['recipient'].lower() != review['from'].lower() or review['slippageBps'] not in ('25', '50', '100') or review['approval'] != 'Only the displayed input may be spent': return False
        native = review['outputContract'].lower() == USDC
        if not native and review['outputContract'] != 'Native ETH': return False
        asset, output = ('ETH', 'USDC') if native else ('USDC', 'ETH')
        amount, minimum, quoted = displayed_units(review['amount'], asset), displayed_units(review['minimumReceived'], output), displayed_units(review['estimatedReceived'], output)
        provider_fee = displayed_units(review['providerFee'], asset, ' (included)')
        return 0 < amount <= (5 * 10 ** 15 if native else 5000000) and 0 < minimum <= quoted and minimum * 10000 >= quoted * (10000 - int(review['slippageBps'])) and provider_fee < amount and review['maximumTotal'] == review['amount'] + ' plus maximum gas'
    except (ValueError, TypeError, KeyError):
        return False


def valid_public_terms_review(review, scope, now=None):
    if not isinstance(review, dict) or scope not in ('trade', 'weth-conversion'):
        return False
    # Never omit an unbounded, structured or unexpected value from the review.
    if len(review) > 40 or any(not isinstance(k, str) or len(k) > 80 or
                              not isinstance(v, str) or not 0 < len(v) <= 8192
                              for k, v in review.items()):
        return False
    if scope == 'trade' and review.get('requiredSigner') == 'LI.FI Ethereum approval version 10':
        return valid_lifi_v10_review(review, now)
    if review.get('network') != 'Ethereum mainnet / chain 1':
        return False
    if not re.fullmatch(r'0x[0-9a-f]{64}', review.get('fingerprint', '')):
        return False
    for key in ('from', 'recipient'):
        if not re.fullmatch(r'0x[0-9a-fA-F]{40}', review.get(key, '')) or int(review[key], 16) == 0:
            return False
    for key in ('gasLimit', 'maximumFeePerGasWei', 'maximumPriorityFeePerGasWei', 'nonce', 'baseUnits'):
        if not re.fullmatch(r'0|[1-9][0-9]{0,77}', review.get(key, '')):
            return False
    if not 21000 <= int(review['gasLimit']) <= 1000000 or int(review['maximumFeePerGasWei']) <= 0:
        return False
    if int(review['maximumPriorityFeePerGasWei']) > int(review['maximumFeePerGasWei']):
        return False
    if 'amount' not in review or 'warning' not in review:
        return False
    try:
        expiry_key = 'deadlineUTC' if scope == 'trade' else 'approvalExpiresUTC'
        expires = dt.datetime.fromisoformat(review[expiry_key].replace('Z', '+00:00'))
        current = now or dt.datetime.now(dt.timezone.utc)
        if expires.tzinfo is None or not current < expires <= current + dt.timedelta(minutes=30):
            return False
    except (ValueError, TypeError, KeyError):
        return False
    if scope == 'trade':
        action, asset = review.get('action'), review.get('asset')
        if action not in ('payment', 'approval', 'swap') or asset not in ('ETH', 'WETH', 'USDC'):
            return False
        token = 'Native ETH' if asset == 'ETH' else {'WETH': WETH, 'USDC': USDC}[asset]
        if review.get('tokenContract', '').lower() != token.lower() or 'maximumFee' not in review:
            return False
        if int(review['baseUnits']) == 0 and action != 'approval':
            return False
        if action == 'approval':
            if asset == 'ETH' or review.get('approvedSpender', '').lower() != ROUTER or review['recipient'].lower() != ROUTER:
                return False
            if int(review['baseUnits']) >= 2 ** 128 or 'allowanceAction' not in review:
                return False
        if action == 'swap':
            output = review.get('outputAsset')
            if asset not in ('WETH', 'USDC') or output not in ('WETH', 'USDC') or output == asset:
                return False
            if review['recipient'].lower() != review['from'].lower() or review.get('router', '').lower() != ROUTER:
                return False
            if review.get('outputContract', '').lower() != {'WETH': WETH, 'USDC': USDC}[output]:
                return False
            if review.get('route') not in ('Uniswap v3 / single pool / 500', 'Uniswap v3 / single pool / 3000'):
                return False
            if not re.fullmatch(r'(?:0(?:\.[0-9]{1,2})?|1(?:\.0{1,2})?)%', review.get('slippage', '')) or 'minimumReceived' not in review:
                return False
    else:
        pair = ('ETH', 'WETH') if review.get('action') == 'Wrap ETH into WETH' else ('WETH', 'ETH')
        if review.get('action') not in ('Wrap ETH into WETH', 'Unwrap WETH into ETH'):
            return False
        if review.get('contract', '').lower() != WETH or review['recipient'].lower() != review['from'].lower():
            return False
        if (review.get('inputAsset'), review.get('outputAsset')) != pair or int(review['baseUnits']) <= 0:
            return False
        if review.get('outputBaseUnits') != review['baseUnits'] or 'maximumFeeETH' not in review:
            return False
    return True


def public_sign_payload(review, scope, password, now=None):
    if not valid_public_terms_review(review, scope, now):
        raise ValueError('Review changed or expired; approve a fresh request.')
    if not isinstance(password, str) or not 0 < len(password) <= 256:
        raise ValueError('Vault passphrase required.')
    return {'scope': scope, 'action': 'sign', 'fingerprint': review['fingerprint'],
            'consent': True, 'password': password}
