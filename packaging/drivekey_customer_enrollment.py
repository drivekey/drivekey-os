"""Purpose-specific app pairing review. No key, file or network access here."""
import datetime as dt
import hashlib
import json
import re
from decimal import Decimal

CAPABILITIES = {
    'ethereum-payments': 'Ethereum payments', 'ethereum-uniswap': 'Uniswap swaps',
    'ethereum-lifi': 'LI.FI swaps', 'ethereum-weth': 'ETH / WETH conversions',
    'ethereum-exact-approvals': 'Exact token approvals and revocations',
    'hinkal-deposits': 'Hinkal deposits', 'hinkal-private-payments': 'Hinkal private payments',
    'hinkal-own-transfers': 'Hinkal own transfers', 'hinkal-withdrawals': 'Hinkal withdrawals',
    'hinkal-private-swaps': 'Hinkal private swaps',
}


def ordered(value, names):
    if not isinstance(value, dict) or set(value) != set(names):
        raise ValueError('Unexpected pairing fields.')
    return {name: value[name] for name in names}


def match(value, pattern):
    if not isinstance(value, str) or not re.fullmatch(pattern, value):
        raise ValueError('Malformed pairing value.')


def digest(value):
    return hashlib.sha256(json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode('utf-8')).hexdigest()


def timestamp(value):
    match(value, r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z')
    return dt.datetime.fromisoformat(value.replace('Z', '+00:00'))


def wallet(value):
    value = ordered(value, ('version', 'deviceId', 'createdAt', 'evmAddress', 'solanaAddress'))
    if type(value['version']) is not int or value['version'] != 3:
        raise ValueError('Unexpected wallet version.')
    match(value['deviceId'], r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
    timestamp(value['createdAt'])
    match(value['evmAddress'], r'0x[0-9a-fA-F]{40}')
    match(value['solanaAddress'], r'[1-9A-HJ-NP-Za-km-z]{32,44}')
    return value


def validate_review(inspection):
    """Pin all displayed typed fields to the broker's exact canonical hashes."""
    if not isinstance(inspection, dict) or inspection.get('canApprove') is not True or inspection.get('canSignTransaction') is not False:
        raise ValueError('Pairing review unavailable.')
    review = ordered(inspection['review'], ('kind', 'requestSha256', 'walletSha256', 'request', 'wallet', 'transactionAuthorized', 'financialAdmission'))
    if review['kind'] != 'customer-enrollment-review' or review['transactionAuthorized'] is not False or review['financialAdmission'] is not False:
        raise ValueError('Unexpected pairing authority.')
    for name in ('requestSha256', 'walletSha256'): match(review[name], r'[0-9a-f]{64}')
    request = ordered(review['request'], ('kind', 'version', 'chainId', 'requestId', 'installationId', 'nonce', 'createdAt', 'expiresAt', 'release', 'capabilities', 'limits', 'expectedWallet'))
    if request['kind'] != 'drivekey-customer-enrollment-request' or any(type(request[k]) is not int or request[k] != 1 for k in ('version', 'chainId')):
        raise ValueError('Unexpected pairing network or version.')
    for name in ('requestId', 'installationId'): match(request[name], r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
    match(request['nonce'], r'[0-9a-f]{64}')
    created, expires, now = timestamp(request['createdAt']), timestamp(request['expiresAt']), dt.datetime.now(dt.timezone.utc)
    if not created <= now < expires or not dt.timedelta(0) < expires - created <= dt.timedelta(days=1):
        raise ValueError('Pairing request expired or clock differs.')
    release = ordered(request['release'], ('releaseId', 'clientSha256', 'usbImageSha256', 'protocolPolicySha256'))
    match(release['releaseId'], r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}')
    for name in ('clientSha256', 'usbImageSha256', 'protocolPolicySha256'): match(release[name], r'[0-9a-f]{64}')
    capabilities = request['capabilities']
    if not isinstance(capabilities, list) or not 1 <= len(capabilities) <= len(CAPABILITIES) or any(not isinstance(v, str) or v not in CAPABILITIES for v in capabilities):
        raise ValueError('Unexpected pairing capabilities.')
    if capabilities != sorted(set(capabilities)): raise ValueError('Noncanonical pairing capabilities.')
    limits = ordered(request['limits'], ('maximumAggregateDebitUsdMicros', 'maximumRouteDebitUsdMicros', 'maximumChargedFeesUsdMicros', 'maximumSlippageBps', 'approvalPolicy', 'maximumConcurrentFundedOperations', 'automaticRebroadcast'))
    for name in ('maximumAggregateDebitUsdMicros', 'maximumRouteDebitUsdMicros', 'maximumChargedFeesUsdMicros'): match(limits[name], r'[1-9][0-9]{0,14}')
    if not int(limits['maximumChargedFeesUsdMicros']) <= int(limits['maximumRouteDebitUsdMicros']) <= int(limits['maximumAggregateDebitUsdMicros']):
        raise ValueError('Inconsistent pairing limits.')
    if type(limits['maximumSlippageBps']) is not int or not 0 <= limits['maximumSlippageBps'] <= 100:
        raise ValueError('Unexpected slippage ceiling.')
    if limits['approvalPolicy'] != 'exact-bounded-only' or type(limits['maximumConcurrentFundedOperations']) is not int or limits['maximumConcurrentFundedOperations'] != 1 or limits['automaticRebroadcast'] is not False:
        raise ValueError('Unexpected pairing permissions.')
    bound_wallet = wallet(review['wallet'])
    if timestamp(bound_wallet['createdAt']) > now: raise ValueError('Wallet is from the future.')
    request.update(release=release, limits=limits)
    if request['expectedWallet'] is not None:
        request['expectedWallet'] = wallet(request['expectedWallet'])
        if digest(request['expectedWallet']) != digest(bound_wallet): raise ValueError('Pairing wallet differs.')
    if digest(request) != review['requestSha256'] or digest(bound_wallet) != review['walletSha256']:
        raise ValueError('Displayed pairing terms differ from their approved hashes.')
    review.update(request=request, wallet=bound_wallet)
    return json.loads(json.dumps(review))


class CustomerEnrollmentPanel:
    def __init__(self, app):
        self.app = app
        self.clear()

    def clear(self):
        self.review = None
        self.approved = False
        self.expected_result = None

    def card(self):
        a = self.app
        c = a.card('Pair the Windows app')
        a.text(c, 'Review a saved app pairing request. This proves control of your Ethereum identity without approving a payment or token allowance.')
        a.button(c, 'Review app pairing', self.start).pack(anchor='w', pady=8)

    def start(self):
        a = self.app
        if a.busy: return
        a.wipe(); self.clear(); a.mode = 'customer-enrollment-pending'
        a.call({'scope': 'customer-enrollment', 'action': 'inspect'}, self.received)

    def fail(self, message):
        a = self.app; a.passphrase.set(''); a.confirmation.set(''); self.clear()
        a.mode = 'customer-enrollment-error'
        a.clear('App pairing stopped', 'Existing files are preserved')
        a.text(a.body, message)
        a.text(a.body, 'Inspect any existing approval before trying again. This action never submits a transaction.')
        a.button(a.body, 'Back to Wallet', lambda: a.show('Wallet')).pack(anchor='w', pady=8)

    def received(self, reply):
        a = self.app; a.passphrase.set(''); a.confirmation.set('')
        if reply.get('ok') is not True:
            self.fail(reply.get('error') or 'Pairing could not be verified.'); return
        if 'inspection' not in reply:
            if self.expected_result is None or any(reply.get(name) != value for name, value in self.expected_result.items()) or reply.get('transactionAuthorized') is not False or reply.get('financialAdmission') is not False:
                self.fail('Unexpected pairing result. Preserve the files for inspection.'); return
            self.clear(); a.mode = 'customer-enrollment-result'; a.clear('Pairing approval saved', 'No funds moved')
            a.text(a.body, 'Import customer-enrollment-approval.json in the same Windows installation. It proves Ethereum wallet control and records the reviewed limits; it does not enable spending.')
            a.button(a.body, 'Back to Wallet', lambda: a.show('Wallet')).pack(anchor='w', pady=8)
            return
        try: review = validate_review(reply['inspection'])
        except (ValueError, TypeError, KeyError, OverflowError):
            self.fail('Invalid, changed or expired app pairing request.'); return
        self.clear(); self.review = review; a.mode = 'customer-enrollment-review'
        a.clear('Review app pairing', 'Ethereum identity proof · no payment or token allowance')
        request, owner = review['request'], review['wallet']
        c = a.card('1 / Wallet identity')
        a.text(c, 'Ethereum mainnet (chain 1) · customer pairing protocol v1')
        a.text(c, 'First pairing: this request was prepared before choosing a wallet.' if request['expectedWallet'] is None else 'This request requires the exact wallet shown below.')
        for label, name in [('Ethereum owner', 'evmAddress'), ('Wallet device', 'deviceId'), ('Wallet created', 'createdAt'), ('Solana public identity', 'solanaAddress')]:
            a.text(c, label, 10); a.text(c, owner[name], mono=True)
        a.text(c, 'This signature proves Ethereum control only. The Solana address is bound metadata, not a Solana control proof.')
        c = a.card('2 / Requested capabilities and ceilings')
        for capability in request['capabilities']: a.text(c, CAPABILITIES[capability])
        limits = request['limits']
        for label, name in [('Aggregate gross debit', 'maximumAggregateDebitUsdMicros'), ('Gross debit per route', 'maximumRouteDebitUsdMicros'), ('Fees charged to your wallets or notes', 'maximumChargedFeesUsdMicros')]:
            a.text(c, label + ': $' + format(Decimal(limits[name]) / Decimal(1000000), 'f'))
        a.text(c, 'Maximum slippage: ' + format(Decimal(limits['maximumSlippageBps']) / Decimal(100), 'f') + '%')
        a.text(c, 'Exact bounded approvals only · one funded operation at a time · no automatic rebroadcast.')
        a.text(c, 'Each transaction still needs its own exact review and approval. This pairing cannot create a budget or grant financial admission.')
        c = a.card('3 / Installation and release binding')
        for label, value in [('Installation', request['installationId']), ('Request', request['requestId']), ('Nonce', request['nonce']), ('Created', request['createdAt']), ('Expires', request['expiresAt']), ('Release', request['release']['releaseId']), ('Client SHA-256', request['release']['clientSha256']), ('USB image SHA-256', request['release']['usbImageSha256']), ('Policy SHA-256', request['release']['protocolPolicySha256']), ('Request SHA-256', review['requestSha256']), ('Wallet SHA-256', review['walletSha256'])]:
            a.text(c, label, 10); a.text(c, value, 12, mono=True)
        a.text(c, 'The signature binds these requested software hashes. It does not itself authenticate an installed release.')
        a.text(c, 'Your encrypted backup will be verified before signing and again before saving. No passphrase is needed to review these terms.')
        a.button(c, 'I approve this app pairing', self.approve, True).pack(fill='x', pady=8)
        a.button(c, 'Cancel', a.cancel).pack(fill='x', pady=8)

    def current_review(self):
        return validate_review({'canApprove': True, 'canSignTransaction': False, 'review': self.review})

    def approve(self):
        a = self.app
        if a.busy or not self.review: return
        try: self.review = self.current_review()
        except (ValueError, TypeError, KeyError, OverflowError):
            self.fail('Pairing terms changed or expired.'); return
        self.approved = True; a.passphrase.set(''); a.confirmation.set('')
        a.mode = 'customer-enrollment-form'; a.clear('Unlock for app pairing', 'One identity signature · no transaction')
        c = a.card('Approved pairing')
        a.text(c, self.review['wallet']['evmAddress'], mono=True)
        a.text(c, self.review['requestSha256'], mono=True)
        entry = a.entry(c, 'Vault passphrase', a.passphrase)
        a.button(c, 'Verify backup and save pairing', self.submit, True).pack(fill='x', pady=8)
        a.button(c, 'Cancel', a.cancel).pack(fill='x', pady=8)
        a.root.after_idle(entry.focus_set)

    def submit(self):
        a = self.app
        if a.busy or not self.review or not self.approved: return
        try: self.review = self.current_review()
        except (ValueError, TypeError, KeyError, OverflowError):
            self.fail('Pairing terms changed or expired.'); return
        hashes = {name: self.review[name] for name in ('requestSha256', 'walletSha256')}
        payload = {'scope': 'customer-enrollment', 'action': 'approve', **hashes, 'consent': True, 'password': a.passphrase.get()}
        a.passphrase.set(''); a.confirmation.set(''); self.clear(); self.expected_result = hashes
        a.mode = 'customer-enrollment-pending'; a.call(payload, self.received)
