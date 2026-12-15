"""Current-vault receiving export through the existing isolated USB broker."""
import re
from drivekey_hinkal_enrollment import HinkalEnrollmentPanel

DISCLOSURE = 'This file links the private receiving address to your public wallet. Share it only with the intended sender. It cannot authorize a transaction.'


class HinkalRecipientPanel(HinkalEnrollmentPanel):
    def card(self):
        a = self.app
        c = a.card('Private receiving details')
        a.text(c, DISCLOSURE)
        for action, label in [('prepare', 'Prepare receiving export'), ('inspect', 'Review receiving export'), ('verify', 'Verify receiving details')]:
            a.button(c, label, lambda action=action: self.start(action)).pack(anchor='w', pady=5)

    def start(self, action):
        a = self.app
        if a.busy:
            return
        a.show('Wallet'); self.clear(); self.action = action
        a.mode = 'hinkal-recipient-pending'
        a.call({'scope': 'hinkal-recipient', 'action': action}, self.received)

    def received(self, reply):
        a = self.app
        a.passphrase.set(''); a.confirmation.set(''); self.approved = False
        if not reply.get('ok'):
            self.clear(); a.mode = 'hinkal-recipient-error'
            a.clear('Receiving export stopped', 'Preserve existing files before continuing')
            a.text(a.body, reply.get('error') or 'Receiving details were not verified.')
        elif reply.get('inspection') is not None:
            inspection = reply['inspection']; r = inspection.get('review') or {}
            try:
                if inspection.get('canExport') is not True or inspection.get('canSign') is not False or r.get('action') != 'hinkal-recipient' or r.get('disclosure') != DISCLOSURE:
                    raise ValueError('Incorrect receiving purpose')
                for key in ('fingerprint', 'accountId'):
                    if not re.fullmatch(r'0x[0-9a-f]{64}', r.get(key, '')):
                        raise ValueError('Incorrect receiving identity')
                if not re.fullmatch(r'0x[0-9a-fA-F]{40}', r.get('owner', '')) or r.get('outputFile') != 'hinkal-private-recipient-binding.json':
                    raise ValueError('Incorrect receiving owner or output')
                self.check_expiry(r)
            except (ValueError, TypeError, KeyError):
                self.received({'ok': False, 'error': 'Invalid or expired receiving review.'}); return
            self.review = dict(r); a.mode = 'hinkal-recipient-review'
            a.clear('Review private receiving details', 'Linked receiving address')
            c = a.card('Hinkal · Ethereum mainnet'); a.text(c, DISCLOSURE)
            for label, key in [('Wallet owner', 'owner'), ('Account identity', 'accountId'), ('Approval fingerprint', 'fingerprint'), ('Deadline', 'expiresAt')]:
                a.text(c, label, 10); a.text(c, str(r[key]), 12, mono=True)
            a.button(c, 'I approve this receiving export', a.screen_command(self.approve), True).pack(fill='x', pady=8)
            a.button(c, 'Cancel', a.cancel).pack(fill='x', pady=8); return
        else:
            self.clear(); a.mode = 'hinkal-recipient-result'
            a.clear('Private receiving details', 'Receiving metadata saved locally')
            a.text(a.body, reply.get('message') or 'Receiving operation completed.')
            a.button(a.body, 'Review receiving request', lambda: self.start('inspect')).pack(anchor='w', pady=8)
            a.button(a.body, 'Verify saved receiving file', lambda: self.start('verify')).pack(anchor='w', pady=8)
        a.button(a.body, 'Back to Wallet', lambda: a.show('Wallet')).pack(anchor='w', pady=8)

    def approve(self):
        a = self.app
        if a.busy or not self.review:
            return
        try:
            self.check_expiry(self.review)
        except (ValueError, KeyError):
            self.received({'ok': False, 'error': 'Receiving approval expired.'}); return
        self.approved = True; a.passphrase.set(''); a.confirmation.set('')
        a.mode = 'hinkal-recipient-form'
        a.clear('Export private receiving details', 'Unlock the approved wallet')
        c = a.card('Approved receiving export')
        a.text(c, self.review['owner'], mono=True); a.text(c, self.review['fingerprint'], mono=True)
        entry = a.entry(c, 'Vault passphrase', a.passphrase)
        a.button(c, 'Sign and save receiving details', a.screen_command(self.submit), True).pack(fill='x', pady=8)
        a.button(c, 'Cancel', a.cancel).pack(fill='x', pady=8)
        a.root.after_idle(entry.focus_set)

    def submit(self):
        a = self.app
        if a.busy or not self.review or not self.approved:
            return
        try:
            self.check_expiry(self.review)
        except (ValueError, KeyError):
            a.passphrase.set(''); self.received({'ok': False, 'error': 'Receiving approval expired.'}); return
        payload = {'scope': 'hinkal-recipient', 'action': 'export', 'fingerprint': self.review['fingerprint'], 'consent': True, 'password': a.passphrase.get()}
        a.passphrase.set(''); a.confirmation.set(''); self.clear()
        a.mode = 'hinkal-recipient-pending'; a.call(payload, self.received)
