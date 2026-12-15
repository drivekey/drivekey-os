"""Structural UI gate; the broker and key worker perform cryptographic checks."""
import datetime as dt
import re


def _exact_asset_amount(units, decimals, asset):
    whole, fraction = divmod(units, 10 ** decimals)
    return str(whole) + '.' + (str(fraction).zfill(decimals).rstrip('0') or '0') + ' ' + asset


def _valid_selected_gross(review, scope):
    # Structural display/approval gate only; provider and key ownership checks
    # are independent. Legacy V1 remains historical data, never a new approval.
    if type(review.get('requestVersion')) is not int or review['requestVersion'] != 2 or review.get('selectedGrossCapEnforced') is not True:
        return False
    asset = review.get('grossInputAsset')
    if asset not in ('ETH', 'USDC') or (scope != 'hinkal-swap' and review.get('asset') != asset):
        return False
    names = ('selectedGrossInputUnits', 'ownChangeUnits', 'netReductionUnits', 'maximumGrossSelectedInputUnits')
    if any(not isinstance(review.get(name), str) or not re.fullmatch(r'0|[1-9][0-9]{0,77}', review[name]) for name in names):
        return False
    gross, change, used, ceiling = (int(review[name]) for name in names)
    if not re.fullmatch(r'[1-9][0-9]{0,38}', review['maximumGrossSelectedInputUnits']) or not 0 < used <= gross <= ceiling or gross - change != used:
        return False
    decimals = 18 if asset == 'ETH' else 6
    for name, value in (('selectedGrossInput', gross), ('ownChange', change), ('netReduction', used), ('maximumGrossSelectedInput', ceiling)):
        if review.get(name) != _exact_asset_amount(value, decimals, asset):
            return False
    return review.get('inputDebit' if scope == 'hinkal-swap' else 'totalDebit') == review['netReduction'] and review.get('grossReview') == 'Selected-note ceiling enforced'


def hinkal_gross_review_labels(scope):
    return {'selectedGrossInput': 'Selected notes', 'ownChange': 'Change returned',
            'netReduction': 'Input used' if scope == 'hinkal-swap' else 'Action input (recipient + fees)',
            'maximumGrossSelectedInput': 'Selected-note ceiling', 'grossReview': 'Selected-note review'}


def valid_hinkal_recovery_review(review, scope):
    return (scope in ('hinkal-payment', 'hinkal-swap', 'hinkal-withdrawal') + SELF_PROOF_SCOPES + SELF_TRANSACTION_SCOPES and isinstance(review, dict)
            and set(review) == {'action', 'fingerprint', 'owner'} and review['action'] == scope
            and isinstance(review['fingerprint'], str) and re.fullmatch(r'0x[0-9a-f]{64}', review['fingerprint']) is not None
            and isinstance(review['owner'], str) and re.fullmatch(r'0x[0-9a-fA-F]{40}', review['owner']) is not None)

SELF_PROOF_SCOPES = ('owned-self-hinkal-payment', 'owned-self-hinkal-withdrawal', 'owned-self-hinkal-swap')
SELF_TRANSACTION_SCOPES = ('owned-self-hinkal-transaction', 'owned-self-hinkal-withdrawal-transaction',
                           'owned-self-hinkal-swap-transaction')
SELF_SWAP_FIELDS = {'outputAsset', 'direction', 'inputAmountBaseUnits', 'quotedOutputBaseUnits', 'minimumOutputBaseUnits',
                    'lifiFeeBaseUnits', 'adapter', 'routeCalldataHash'}


def _valid_self_swap_terms(review):
    eth, usdc = '0x' + '00' * 20, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
    tokens = {'eth-usdc': (eth, usdc), 'usdc-eth': (usdc, eth)}
    if tokens.get(review['direction']) != (review['asset'], review['outputAsset']):
        return False
    if review['adapter'] != '0xfF0b792E9833B8aFb8BDE1f6695717e1A87968A3' or not re.fullmatch(r'0x[0-9a-f]{64}', review['routeCalldataHash']):
        return False
    names = ('inputAmountBaseUnits', 'quotedOutputBaseUnits', 'minimumOutputBaseUnits', 'lifiFeeBaseUnits')
    if any(not isinstance(review[k], str) or not re.fullmatch(r'0|[1-9][0-9]{0,38}', review[k]) for k in names):
        return False
    amount, quoted, minimum, fee = (int(review[k]) for k in names)
    return amount > 0 and 0 < minimum <= quoted and minimum * 10000 >= quoted * 9900 and fee * 10000 <= amount * 25


def valid_owned_self_hinkal_review(review, now=None, *, scope='owned-self-hinkal-payment'):
    if scope not in SELF_PROOF_SCOPES:
        return False
    withdrawal = scope == 'owned-self-hinkal-withdrawal'
    swap = scope == 'owned-self-hinkal-swap'
    recipient_key = 'publicRecipient' if withdrawal else 'recipientInfo'
    amount_key = 'inputAmountBaseUnits' if swap else 'recipientAmountBaseUnits'
    required = {'action', 'fingerprint', 'owner', amount_key, 'selectedGrossInputUnits', 'maximumGrossSelectedInputUnits', 'ownChangeUnits', 'asset', 'originalSender', 'relay', 'expiresAt', 'mainnetAuthority'}
    required |= SELF_SWAP_FIELDS if swap else {recipient_key}
    owners = {'0xfc9e952808d9251a3b1f1ea6988873c79a2e68b4', '0x73cdec182d40b78ba876292324972acde98df621', '0x67e9e8717d499d9f3dcdf066c7ea63647af3fa16'}
    try:
        if not isinstance(review, dict) or set(review) != required or review['action'] != scope or review['mainnetAuthority'] is not False: return False
        if review['owner'].lower() not in owners or review['originalSender'] != review['owner'] or review['relay'] != '0x' + '00' * 20: return False
        if not re.fullmatch(r'0x[0-9a-f]{64}', review['fingerprint']): return False
        if swap:
            if not _valid_self_swap_terms(review): return False
        else:
            recipient = review[recipient_key]
            if not isinstance(recipient, str) or not 1 <= len(recipient) <= 512 or withdrawal and recipient != review['owner']: return False
        if review['asset'] not in ('0x' + '00' * 20, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'): return False
        names = (amount_key, 'selectedGrossInputUnits', 'maximumGrossSelectedInputUnits', 'ownChangeUnits')
        if any(not isinstance(review[k], str) or not re.fullmatch(r'0|[1-9][0-9]{0,38}', review[k]) for k in names): return False
        amount, selected, maximum, change = (int(review[k]) for k in names)
        if amount <= 0 or selected != amount + change or selected > maximum: return False
        expires = dt.datetime.fromisoformat(review['expiresAt'].replace('Z', '+00:00'))
        current = now or dt.datetime.now(dt.timezone.utc)
        return expires.tzinfo is not None and dt.timedelta(0) < expires - current <= dt.timedelta(minutes=10)
    except (KeyError, TypeError, ValueError, AttributeError):
        return False


def valid_owned_self_transaction_review(review, now=None, *, scope='owned-self-hinkal-transaction'):
    if scope not in SELF_TRANSACTION_SCOPES: return False
    withdrawal = scope == 'owned-self-hinkal-withdrawal-transaction'
    swap = scope == 'owned-self-hinkal-swap-transaction'
    recipient_key = 'publicRecipient' if withdrawal else 'recipientInfo'
    amount_key = 'inputAmountBaseUnits' if swap else 'recipientAmountBaseUnits'
    required = {'action', 'fingerprint', 'owner', 'asset', 'selectedGrossInputUnits', amount_key, 'ownChangeUnits', 'contract', 'mainCodeHash', 'nonce', 'gasLimit', 'maxFeePerGas', 'maxPriorityFeePerGas', 'minimumNativeReserveWei', 'maximumNetworkFeeWei', 'maximumFundingDebitWei', 'expiresAt', 'pairingsVerified', 'budgetReservationRequired', 'spendingAuthorized', 'financialAuthority', 'mainnetAuthority'}
    required |= SELF_SWAP_FIELDS if swap else {recipient_key}
    owners = {'0xfc9e952808d9251a3b1f1ea6988873c79a2e68b4', '0x73cdec182d40b78ba876292324972acde98df621', '0x67e9e8717d499d9f3dcdf066c7ea63647af3fa16'}
    try:
        if not isinstance(review, dict) or set(review) != required or review['action'] != scope: return False
        if any(review[k] is not False for k in ('pairingsVerified', 'spendingAuthorized', 'financialAuthority', 'mainnetAuthority')) or review['budgetReservationRequired'] is not True: return False
        if review['owner'].lower() not in owners or review['contract'] != '0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4' or review['mainCodeHash'] != '0xba5c6b85f6446750eca69239ef88931d952e004bde704822c13d836c9cd4680a': return False
        if not re.fullmatch(r'0x[0-9a-f]{64}', review['fingerprint']): return False
        if swap:
            if not _valid_self_swap_terms(review): return False
        else:
            recipient = review[recipient_key]
            if not isinstance(recipient, str) or not 1 <= len(recipient) <= 512 or withdrawal and recipient != review['owner']: return False
        if review['asset'] not in ('0x' + '00' * 20, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'): return False
        amounts = ('selectedGrossInputUnits', amount_key, 'ownChangeUnits', 'minimumNativeReserveWei', 'maximumNetworkFeeWei', 'maximumFundingDebitWei')
        if any(not isinstance(review[k], str) or not re.fullmatch(r'0|[1-9][0-9]{0,38}', review[k]) for k in amounts): return False
        if not 0 < int(review[amount_key]) <= int(review['selectedGrossInputUnits']) or int(review['selectedGrossInputUnits']) != int(review[amount_key]) + int(review['ownChangeUnits']): return False
        names = ('nonce', 'gasLimit', 'maxFeePerGas', 'maxPriorityFeePerGas')
        if any(not isinstance(review[k], str) or not re.fullmatch(r'0x(?:0|[1-9a-f][0-9a-f]{0,63})', review[k]) for k in names): return False
        nonce, gas, fee, priority = (int(review[k], 16) for k in names)
        if nonce > 4294967295 or not 21000 <= gas <= 2000000 or fee <= 0 or priority > fee or gas * fee != int(review['maximumNetworkFeeWei']) or review['maximumFundingDebitWei'] != review['maximumNetworkFeeWei'] or int(review['minimumNativeReserveWei']) <= 0: return False
        expires = dt.datetime.fromisoformat(review['expiresAt'].replace('Z', '+00:00'))
        return expires.tzinfo is not None and dt.timedelta(0) < expires - (now or dt.datetime.now(dt.timezone.utc)) <= dt.timedelta(minutes=10)
    except (KeyError, TypeError, ValueError, AttributeError): return False


def valid_hinkal_terms_review(review, scope):
    if not isinstance(review, dict) or scope not in ('hinkal-payment', 'hinkal-swap', 'hinkal-withdrawal'):
        return False
    if review.get('action') != scope or review.get('reviewStage') != 'public-terms' or review.get('chainId') != 1:
        return False
    if review.get('providerSignatureVerified') is not True or review.get('noteOwnershipVerified') is not False or review.get('signatureCreated') is not False:
        return False
    if not re.fullmatch(r'0x[0-9a-f]{64}', review.get('fingerprint', '')) or not re.fullmatch(r'0x[0-9a-fA-F]{40}', review.get('owner', '')):
        return False
    if not _valid_selected_gross(review, scope):
        return False
    fields = ('totalDebit', 'totalFee', 'recipientAmount', 'recipient', 'contract', 'relay') if scope in ('hinkal-payment', 'hinkal-withdrawal') else (
        'inputDebit', 'minimumNetOutput', 'minimumGrossOutput', 'relayFee', 'lifiFee', 'variableFeeBps', 'contract', 'relay', 'destination')
    if any(not isinstance(review.get(key), str) or not 0 < len(review[key]) <= 512 for key in fields):
        return False
    try:
        expires = dt.datetime.fromisoformat(review['expiresAt'].replace('Z', '+00:00'))
        now = dt.datetime.now(dt.timezone.utc)
        return expires.tzinfo is not None and now < expires <= now + dt.timedelta(minutes=10)
    except (ValueError, TypeError, KeyError, AttributeError):
        return False


def _valid_hinkal_deposit_review(review, asset):
    if not isinstance(review, dict) or len(review) > 40 or any(not isinstance(k, str) or len(k) > 80 or
            not isinstance(v, str) or not 0 < len(v) <= 512 for k, v in review.items()):
        return False
    contract = '0x7cb60446d7635c68edf1c568cac74a1f98c1cfa4'
    token = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    action = review.get('action')
    native = asset == 'ETH'
    network = review.get('network')
    if network == 'Local Ethereum fork / disposable test wallet / chain 1':
        if review.get('fundingAddress', '').lower() not in (
                '0xfc9e952808d9251a3b1f1ea6988873c79a2e68b4',
                '0x73cdec182d40b78ba876292324972acde98df621',
                '0x67e9e8717d499d9f3dcdf066c7ea63647af3fa16'):
            return False
    elif network != 'Ethereum mainnet / chain 1':
        return False
    if action not in (('deposit',) if native else ('approve-exact', 'revoke-before-approval', 'deposit')) or review.get('asset') != asset or review.get('decimals') != ('18' if native else '6'):
        return False
    if review.get('depositContract', '').lower() != contract or review.get('tokenContract', '').lower() != ('native eth' if native else token):
        return False
    if not re.fullmatch(r'0x[0-9a-fA-F]{40}', review.get('fundingAddress', '')) or int(review['fundingAddress'], 16) == 0:
        return False
    for name in ('fingerprint', 'accountId'):
        if not re.fullmatch(r'0x[0-9a-f]{64}', review.get(name, '')):
            return False
    for name in ('depositBaseUnits', 'permissionBaseUnits', 'nonce', 'gasLimit', 'maximumFeePerGasWei', 'maximumPriorityFeePerGasWei', 'maximumNetworkFeeWei', 'minimumNativeReserveWei'):
        if not re.fullmatch(r'0|[1-9][0-9]{0,77}', review.get(name, '')):
            return False
    if not 0 < int(review['depositBaseUnits']) < 2 ** 128 or not 21000 <= int(review['gasLimit']) <= 2000000:
        return False
    if review.get('transactionValueWei') != (review['depositBaseUnits'] if native else '0'):
        return False
    fee, tip = int(review['maximumFeePerGasWei']), int(review['maximumPriorityFeePerGasWei'])
    if fee <= 0 or tip > fee or int(review['maximumNetworkFeeWei']) != int(review['gasLimit']) * fee or int(review['minimumNativeReserveWei']) <= 0:
        return False
    if native and review.get('maximumFundingDebitWei') != str(int(review['depositBaseUnits']) + int(review['maximumNetworkFeeWei'])):
        return False
    if review.get('transactionTo', '').lower() != (contract if action == 'deposit' else token):
        return False
    if review['permissionBaseUnits'] != (review['depositBaseUnits'] if action == 'approve-exact' else '0') or review.get('approvedSpender') != ('No new permission' if action == 'deposit' else '0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4'):
        return False
    if not all(review.get(name) for name in ('privateRecipientInfo', 'depositAmount', 'receivingCheck', 'nextStep')):
        return False
    try:
        expires = dt.datetime.fromisoformat(review['expiresAt'].replace('Z', '+00:00'))
        now = dt.datetime.now(dt.timezone.utc)
        return expires.tzinfo is not None and now < expires <= now + dt.timedelta(minutes=10)
    except (ValueError, TypeError, KeyError, AttributeError):
        return False


def valid_hinkal_usdc_deposit_review(review):
    return _valid_hinkal_deposit_review(review, 'USDC')


def valid_hinkal_eth_deposit_review(review):
    return _valid_hinkal_deposit_review(review, 'ETH')
