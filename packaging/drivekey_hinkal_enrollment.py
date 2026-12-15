"""Public Hinkal enrollment UI. This authorizes no spending transaction."""
import datetime as dt
import re


class HinkalEnrollmentPanel:
    def __init__(self, app):
        self.app = app
        self.clear()

    def clear(self):
        self.review = None
        self.approved = False
        self.action = None

    def card(self):
        a = self.app
        c = a.card('Hinkal account', icon_name='Key')
        a.text(c, 'Ethereum mainnet · Establish the public Hinkal spending identity from this encrypted vault. No payment or swap is authorized.')
        a.text(c, 'Keep the encrypted vault backup. The public account file cannot recover private keys.')
        for action, label in [('prepare', 'Prepare Hinkal enrollment'), ('inspect', 'Review Hinkal enrollment'), ('account', 'Verify saved Hinkal account')]:
            a.button(c, label, lambda action=action: self.start(action), icon_name='Review & sign').pack(anchor='w', pady=5)

    def start(self, action):
        a = self.app
        if a.busy:
            return
        if a.profile != 'multi':
            a.select_profile('multi')
        a.show('Wallet')
        self.clear()
        self.action = action
        a.mode = 'hinkal-enrollment-pending'
        a.call({'scope': 'hinkal-enrollment', 'action': action}, self.received)

    def received(self, reply):
        a = self.app
        a.passphrase.set('')
        a.confirmation.set('')
        self.approved = False
        if not reply.get('ok'):
            self.clear()
            a.mode = 'hinkal-enrollment-error'
            a.clear('Hinkal enrollment stopped', 'No spending transaction was authorized.')
            a.text(a.body, reply.get('error') or 'Preserve any existing files and verify the saved account before retrying.')
            a.button(a.body, 'Back to Wallet', lambda: a.show('Wallet')).pack(anchor='w', pady=8)
            return
        inspection = reply.get('inspection')
        if inspection is not None:
            r = inspection.get('review') or {}
            try:
                if inspection.get('canEnroll') is not True or inspection.get('canSign') is not False:
                    raise ValueError('Enrollment review is not ready.')
                if r.get('action') != 'hinkal-enrollment' or r.get('chainId') != 1 or r.get('keyProfile') != 'hinkal-sdk-v1':
                    raise ValueError('Unexpected Hinkal enrollment profile.')
                if not re.fullmatch(r'0x[0-9a-f]{64}', r.get('fingerprint', '')) or not re.fullmatch(r'0x[0-9a-fA-F]{40}', r.get('owner', '')):
                    raise ValueError('Malformed Hinkal enrollment identity.')
                self.check_expiry(r)
            except (ValueError, TypeError, KeyError):
                self.received({'ok': False, 'error': 'Invalid or expired Hinkal enrollment review.'})
                return
            self.review = dict(r)
            a.mode = 'hinkal-enrollment-review'
            a.clear('Review Hinkal enrollment', 'Public identity only — no payment or swap')
            c = a.card('Hinkal · Ethereum mainnet')
            for label, key in [('Wallet owner', 'owner'), ('Vault device', 'deviceId'), ('Key profile', 'keyProfile'),
                               ('Approval fingerprint', 'fingerprint'), ('Approval deadline', 'expiresAt')]:
                a.text(c, label, 10)
                a.text(c, str(r.get(key, '')), 12, mono=True)
            a.text(c, 'Only the public spending key and fixed-purpose attestations will be saved. The login signature and viewing key stay inside the isolated worker.')
            a.button(c, 'I approve this Hinkal enrollment', a.screen_command(self.approve), True).pack(fill='x', pady=8)
            a.button(c, 'Cancel', a.cancel).pack(fill='x', pady=8)
            return
        self.clear()
        a.mode = 'hinkal-enrollment-result'
        a.clear('Hinkal account', 'No funds moved')
        a.text(a.body, reply.get('message') or 'Operation completed.')
        if reply.get('accountId'):
            a.text(a.body, 'Public account identity')
            a.text(a.body, str(reply['accountId']), mono=True)
        a.button(a.body, 'Review enrollment request', lambda: self.start('inspect')).pack(anchor='w', pady=8)
        a.button(a.body, 'Verify saved account', lambda: self.start('account')).pack(anchor='w', pady=8)
        a.button(a.body, 'Back to Wallet', lambda: a.show('Wallet')).pack(anchor='w', pady=8)

    @staticmethod
    def check_expiry(review):
        if not isinstance(review['expiresAt'], str):
            raise ValueError('Invalid Hinkal enrollment deadline.')
        expires = dt.datetime.fromisoformat(review['expiresAt'].replace('Z', '+00:00'))
        now = dt.datetime.now(dt.timezone.utc)
        if expires.tzinfo is None or expires <= now or expires > now + dt.timedelta(minutes=10):
            raise ValueError('Hinkal enrollment approval expired.')

    def approve(self):
        a = self.app
        if a.busy or not self.review:
            return
        try:
            self.check_expiry(self.review)
        except (ValueError, KeyError):
            self.received({'ok': False, 'error': 'Hinkal enrollment approval expired.'})
            return
        self.approved = True
        a.passphrase.set('')
        a.confirmation.set('')
        a.mode = 'hinkal-enrollment-form'
        a.clear('Unlock for Hinkal enrollment', 'Public identity only — no transaction')
        c = a.card('Approved Hinkal enrollment')
        a.text(c, self.review['owner'], mono=True)
        a.text(c, self.review['fingerprint'], mono=True)
        entry = a.entry(c, 'Vault passphrase', a.passphrase)
        a.button(c, 'Enroll and save public account', a.screen_command(self.submit), True).pack(fill='x', pady=8)
        a.button(c, 'Cancel', a.cancel).pack(fill='x', pady=8)
        a.root.after_idle(entry.focus_set)

    def submit(self):
        a = self.app
        if a.busy or not self.review or not self.approved:
            return
        try:
            self.check_expiry(self.review)
        except (ValueError, KeyError):
            a.passphrase.set('')
            self.received({'ok': False, 'error': 'Hinkal enrollment approval expired.'})
            return
        payload = {'scope': 'hinkal-enrollment', 'action': 'enroll', 'fingerprint': self.review['fingerprint'],
                   'consent': True, 'password': a.passphrase.get()}
        a.passphrase.set('')
        a.confirmation.set('')
        self.clear()
        self.action = 'enroll'
        a.mode = 'hinkal-enrollment-pending'
        a.call(payload, self.received)
