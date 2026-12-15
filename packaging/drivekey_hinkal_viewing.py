"""Explicitly approved, separately encrypted online viewing access."""
import re
import tkinter as tk
from drivekey_hinkal_enrollment import HinkalEnrollmentPanel

DISCLOSURE = 'Online viewing access reveals balances and links activity; it cannot sign spending transactions.'


class HinkalViewingPanel(HinkalEnrollmentPanel):
    def __init__(self, app):
        self.viewing_password = tk.StringVar(master=app.root)
        self.viewing_confirmation = tk.StringVar(master=app.root)
        super().__init__(app)

    def clear(self):
        super().clear()
        self.viewing_password.set('')
        self.viewing_confirmation.set('')

    def card(self):
        a = self.app
        c = a.card('Hinkal online viewing access', icon_name='Key')
        a.text(c, DISCLOSURE)
        a.text(c, 'Create this only after Hinkal account enrollment. Use a separate viewing passphrase online; keep the wallet passphrase offline.')
        for action, label in [('prepare', 'Prepare viewing export'), ('inspect', 'Review viewing export'), ('verify', 'Verify encrypted viewing file')]:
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
        a.mode = 'hinkal-viewing-pending'
        a.call({'scope': 'hinkal-viewing', 'action': action}, self.received)

    def received(self, reply):
        a = self.app
        a.passphrase.set('')
        a.confirmation.set('')
        self.viewing_password.set('')
        self.viewing_confirmation.set('')
        self.approved = False
        if not reply.get('ok'):
            self.clear()
            a.mode = 'hinkal-viewing-error'
            a.clear('Viewing export stopped', 'No spending transaction was authorized.')
            a.text(a.body, reply.get('error') or 'Preserve any existing file and verify it before retrying.')
            a.button(a.body, 'Back to Wallet', lambda: a.show('Wallet')).pack(anchor='w', pady=8)
            return
        inspection = reply.get('inspection')
        if inspection is not None:
            r = inspection.get('review') or {}
            try:
                if inspection.get('canExport') is not True or inspection.get('canSign') is not False:
                    raise ValueError('Viewing export is not ready.')
                if r.get('action') != 'hinkal-viewing' or r.get('disclosure') != DISCLOSURE:
                    raise ValueError('Incorrect viewing scope.')
                for key in ('fingerprint', 'accountId'):
                    if not re.fullmatch(r'0x[0-9a-f]{64}', r.get(key, '')):
                        raise ValueError('Malformed viewing identity.')
                if not re.fullmatch(r'0x[0-9a-fA-F]{40}', r.get('owner', '')):
                    raise ValueError('Malformed owner.')
                self.check_expiry(r)
            except (ValueError, TypeError, KeyError):
                self.received({'ok': False, 'error': 'Invalid or expired viewing-export review.'})
                return
            self.review = dict(r)
            a.mode = 'hinkal-viewing-review'
            a.clear('Review online viewing access', 'Privacy-sensitive export — no spending key')
            c = a.card('Hinkal · Ethereum mainnet')
            a.text(c, DISCLOSURE)
            for label, key in [('Wallet owner', 'owner'), ('Account identity', 'accountId'), ('Approval fingerprint', 'fingerprint'), ('Deadline', 'expiresAt')]:
                a.text(c, label, 10)
                a.text(c, str(r[key]), 12, mono=True)
            a.button(c, 'I approve online viewing access', a.screen_command(self.approve), True).pack(fill='x', pady=8)
            a.button(c, 'Cancel', a.cancel).pack(fill='x', pady=8)
            return
        self.clear()
        a.mode = 'hinkal-viewing-result'
        a.clear('Hinkal viewing access', 'No spending key exported')
        a.text(a.body, reply.get('message') or 'Viewing-access operation completed.')
        a.button(a.body, 'Review viewing request', lambda: self.start('inspect')).pack(anchor='w', pady=8)
        a.button(a.body, 'Verify saved file', lambda: self.start('verify')).pack(anchor='w', pady=8)
        a.button(a.body, 'Back to Wallet', lambda: a.show('Wallet')).pack(anchor='w', pady=8)

    def approve(self):
        a = self.app
        if a.busy or not self.review:
            return
        try:
            self.check_expiry(self.review)
        except (ValueError, KeyError):
            self.received({'ok': False, 'error': 'Viewing-export approval expired.'})
            return
        self.approved = True
        a.passphrase.set('')
        self.viewing_password.set('')
        self.viewing_confirmation.set('')
        a.mode = 'hinkal-viewing-form'
        a.clear('Encrypt online viewing access', 'Use two different passphrases')
        c = a.card('Keep the wallet passphrase offline')
        a.text(c, 'The online app will ask only for the viewing passphrase. Anyone who unlocks that file can inspect balances and link activity.')
        entry = a.entry(c, 'Offline wallet passphrase', a.passphrase)
        a.entry(c, 'Separate viewing passphrase (at least 12 characters)', self.viewing_password)
        a.entry(c, 'Repeat viewing passphrase', self.viewing_confirmation)
        a.button(c, 'Encrypt and save viewing access', a.screen_command(self.submit), True).pack(fill='x', pady=8)
        a.button(c, 'Cancel', a.cancel).pack(fill='x', pady=8)
        a.root.after_idle(entry.focus_set)

    def submit(self):
        a = self.app
        if a.busy or not self.review or not self.approved:
            return
        try:
            self.check_expiry(self.review)
            viewing = self.viewing_password.get()
            if len(viewing) < 12 or len(viewing) > 256 or viewing != self.viewing_confirmation.get() or viewing == a.passphrase.get():
                raise ValueError('Use a matching, separate viewing passphrase of 12 to 256 characters.')
        except (ValueError, KeyError) as error:
            self.received({'ok': False, 'error': str(error)})
            return
        payload = {'scope': 'hinkal-viewing', 'action': 'export', 'fingerprint': self.review['fingerprint'],
                   'consent': True, 'password': a.passphrase.get(), 'viewingPassword': viewing}
        a.passphrase.set('')
        a.confirmation.set('')
        self.clear()
        a.mode = 'hinkal-viewing-pending'
        a.call(payload, self.received)
