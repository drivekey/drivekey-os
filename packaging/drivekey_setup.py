"""Shared native workspace and bounded setup UI. No keys or file IO here.

Two hosts use this module. The combined desktop draws on the glass engine. The Hinkal-only desktop is
plain Tk and its image carries no glass engine, so it keeps the plain screens (PlainSetup, PlainNavigation).
Both run the same checks and build the same setup payload."""
import re
import tkinter as tk
from drivekey_design_tokens import COLORS
try:
    from drivekey_glass import INK, SOFT, FAINT, GOOD, WARN, short_address
except ImportError:      # Hinkal-only image: no glass engine on board, and the plain screens never use these names
    INK = SOFT = FAINT = GOOD = WARN = short_address = None

STAGES = {'wallet': 'Encrypted wallet', 'public-identity': 'Public identity', 'backup': 'Encrypted backup',
          'hinkal-account': 'Hinkal identity', 'viewing-access': 'Encrypted viewing export'}
DISCLOSURE = 'Online viewing access reveals balances and links activity; it cannot sign spending transactions.'
SCOPE = 'We will create or verify the encrypted backup, then derive and attest your public Hinkal account. This does not move funds or approve token spending.'
CONSENT = 'I approve the wallet setup and Hinkal identity signatures listed above.'
VIEWING_ENABLE = 'Create encrypted viewing access for the online dapp'
VIEWING_EXISTING = 'Your existing encrypted viewing export will be checked. Its password is unchanged and will not be tested here.'
VIEWING_CONSENT = 'I understand the viewing disclosure and approve this encrypted export.'
NEED_CONSENT = 'Approve the listed setup and Hinkal identity scope first.'
NEED_PASSWORD = 'Use 16–256 characters and matching wallet passphrases.'
NEED_VIEWING = 'Approve viewing access and enter matching, distinct viewing passphrases (12–256 characters).'
# Request files the workspace can open, in the order they are listed: (file, label, scope, coin, test-only)
REQUESTS = [
    ('unsigned-trade-request.json', 'Payment or swap', 'trade', 'eth', False),
    ('unsigned-weth-conversion.json', 'ETH / WETH conversion', 'weth-conversion', 'eth', False),
    ('unsigned-robinhood-transfer.json', 'Robinhood Chain payment', 'robinhood-transfer', 'eth', False),
    ('unsigned-hinkal-payment.json', 'Private payment', 'hinkal-payment', 'eth', False),
    ('unsigned-hinkal-swap.json', 'Private swap', 'hinkal-swap', 'eth', False),
    ('unsigned-hinkal-eth-deposit.json', 'Private ETH deposit', 'hinkal-eth-deposit', 'eth', False),
    ('unsigned-hinkal-usdc-deposit.json', 'Private USDC deposit', 'hinkal-usdc-deposit', 'usdc', False),
    ('unsigned-hinkal-withdrawal.json', 'Private withdrawal', 'hinkal-withdrawal', 'eth', False),
    ('unsigned-cctp-direct-request.json', 'USDC bridge', 'cctp-direct', 'usdc', False),
    ('unsigned-owned-self-hinkal-payment.json', 'Test payment', 'owned-self-hinkal-payment', 'eth', True),
    ('owned-self-hinkal-transaction-context.json', 'Test gas step (payment)', 'owned-self-hinkal-transaction', 'eth', True),
    ('unsigned-owned-self-hinkal-swap.json', 'Test swap', 'owned-self-hinkal-swap', 'eth', True),
    ('owned-self-hinkal-swap-transaction-context.json', 'Test gas step (swap)', 'owned-self-hinkal-swap-transaction', 'eth', True),
    ('unsigned-owned-self-hinkal-withdrawal.json', 'Test withdrawal', 'owned-self-hinkal-withdrawal', 'eth', True),
    ('owned-self-hinkal-withdrawal-transaction-context.json', 'Test gas step (withdrawal)', 'owned-self-hinkal-withdrawal-transaction', 'eth', True),
]
HINKAL_ONLY = ('hinkal-payment', 'hinkal-swap')


def glass(app):
    """True on the glass desktop; False on a plain Tk host (the Hinkal-only desktop)."""
    return hasattr(app, 'mark_section')


def setup_payload(panel, state, mode):
    """The checks every setup form runs before anything is sent, then the payload. Returns (payload, None) or (None, message).
    Consent is read from the ticks; nothing here assumes it."""
    a = panel.app
    secret = a.passphrase.get(); view = panel.viewing_password.get()
    if not panel.enrollment_consent.get(): return None, NEED_CONSENT
    if mode == 'create' and (len(secret) < 16 or len(secret) > 256 or secret != a.confirmation.get()): return None, NEED_PASSWORD
    viewing = {'enabled': False}
    if panel.viewing_enabled.get():
        if not panel.viewing_consent.get() or len(view) < 12 or len(view) > 256 or view != panel.viewing_confirmation.get() or view == secret:
            return None, NEED_VIEWING
        viewing = {'enabled': True, 'password': view, 'confirmation': view, 'consent': True}
    return {'scope': 'setup', 'action': 'complete', 'mode': mode, 'snapshot': state['snapshot'],
            'password': secret, 'confirmation': a.confirmation.get() if mode == 'create' else secret,
            'consent': True, 'enrollmentConsent': True, 'viewing': viewing}, None


class PlainSetup:
    """The setup screens on plain Tk widgets (Hinkal-only desktop)."""

    def choose(self, reply):
        a = self.app; a.wipe(); a.mode = 'setup-choice'; a.clear('Set up wallet', 'One guided offline session')
        state = reply.get('setup')
        if reply.get('ok') is not True or not isinstance(state, dict) or not re.fullmatch('[0-9a-f]{64}', str(state.get('snapshot', ''))):
            a.result({'error': reply.get('error', 'Setup files could not be inspected. Preserve them and open Recovery.')}); return
        card = a.card('Choose how to start')
        a.text(card, 'Wallet, backup and Hinkal identity stay together. Existing files are verified and preserved.')
        wallet = state.get('wallet') or {}
        if wallet.get('evmAddress'): a.text(card, wallet['evmAddress'], 12, mono=True)
        modes = state.get('modes', [])
        for mode, label in [('create', 'Create a new wallet'), ('resume', 'Resume this wallet’s setup'), ('restore', 'Restore this encrypted backup')]:
            if mode in modes:
                a.button(card, label, lambda m=mode: self.form(state, m), True).pack(fill='x', pady=8)
        if not modes: a.text(card, 'These files need recovery review before setup. Nothing will be replaced.', color=COLORS['warning'])
        a.button(card, 'Recovery', lambda: a.show('Recovery')).pack(anchor='w', pady=8)

    def checkbox(self, card, label, variable):
        widget = tk.Checkbutton(card, text=label, variable=variable, bg=COLORS['surface'], fg=COLORS['text'],
            activebackground=COLORS['surface'], activeforeground=COLORS['text'], selectcolor=COLORS['raised'],
            justify='left', anchor='w', wraplength=740, padx=0, pady=8, takefocus=True)
        widget.pack(fill='x'); return widget

    def form(self, state, mode):
        a = self.app; a.wipe(); a.mode = 'setup-form'; a.clear('Set up wallet', 'Create · Protect · Connect')
        card = a.card('1 / Protect your wallet')
        a.text(card, 'Keep this password offline. Enter it for this session only.')
        a.entry(card, 'Wallet passphrase' + (' (16–256 characters)' if mode == 'create' else ''), a.passphrase)
        if mode == 'create': a.entry(card, 'Confirm wallet passphrase', a.confirmation)
        card = a.card('2 / Connect your Hinkal identity')
        a.text(card, SCOPE)
        self.checkbox(card, CONSENT, self.enrollment_consent)
        card = a.card('3 / Optional private activity in the dapp')
        if state.get('files', {}).get('viewing') == 'present':
            a.text(card, VIEWING_EXISTING)
        else:
            self.checkbox(card, VIEWING_ENABLE, self.viewing_enabled)
            a.text(card, DISCLOSURE)
            a.entry(card, 'Separate viewing passphrase (at least 12 characters)', self.viewing_password)
            a.entry(card, 'Confirm viewing passphrase', self.viewing_confirmation)
            self.checkbox(card, VIEWING_CONSENT, self.viewing_consent)
        card = a.card('Ready for this offline session')
        a.text(card, 'The backup created here is on this USB. A separate-device restore test is still needed. Each payment or swap will keep its own exact review.')
        def run():
            payload, problem = setup_payload(self, state, mode)
            if problem: a.message.set(problem); return
            a.call(payload, self.result)
        a.button(card, 'Complete offline setup', run, True).pack(fill='x', pady=8)
        a.button(card, 'Cancel', a.cancel).pack(anchor='w', pady=8)

    def result(self, reply):
        a = self.app; a.wipe(); a.mode = 'setup-result'
        state = reply.get('setup') or {}; verified = reply.get('ok') is True and state.get('verified') is True
        a.clear('Offline setup verified' if verified else 'Setup needs attention', 'No transaction was submitted')
        card = a.card('Verified in this session' if verified else 'Your saved progress')
        for step in state.get('completed', []):
            if isinstance(step, dict) and step.get('state') == 'verified' and step.get('stage') in STAGES:
                a.text(card, STAGES[step['stage']] + ' / verified', color=COLORS['success'])
        a.text(card, str(reply.get('message') or reply.get('error') or 'Inspect existing files before continuing.')[:2048])
        if verified:
            a.text(card, 'Next: save the encrypted backup on a second USB and test restoration. Import the public account and optional encrypted viewing file in the dapp. Keep your wallet passphrase offline.')
        a.button(card, 'Inspect and resume setup', self.begin).pack(anchor='w', pady=8)
        a.button(card, 'Home', lambda: a.refresh('Home'), True).pack(anchor='w', pady=8)


class GuidedSetupPanel(PlainSetup):
    """One guided session creates the wallet, its encrypted backup and the private account.
    The password is typed twice, the listed scope is approved with a tick, and viewing access is an optional,
    separately approved step with its own passphrase."""

    def __init__(self, app):
        self.app = app
        self.viewing_password = tk.StringVar(app.root)
        self.viewing_confirmation = tk.StringVar(app.root)
        self.enrollment_consent = tk.BooleanVar(app.root, False)
        self.viewing_enabled = tk.BooleanVar(app.root, False)
        self.viewing_consent = tk.BooleanVar(app.root, False)

    def clear(self):
        self.viewing_password.set(''); self.viewing_confirmation.set('')
        self.enrollment_consent.set(False); self.viewing_enabled.set(False); self.viewing_consent.set(False)

    def begin(self):
        self.app.wipe()
        self.app.call({'scope': 'setup', 'action': 'inspect'}, self.choose)

    def choose(self, reply):
        a = self.app
        if not glass(a): return PlainSetup.choose(self, reply)
        a.wipe(); a.mode = 'setup-choice'
        state = reply.get('setup')
        if reply.get('ok') is not True or not isinstance(state, dict) or not re.fullmatch('[0-9a-f]{64}', str(state.get('snapshot', ''))):
            a.result({'error': reply.get('error', 'Setup files could not be inspected. Preserve them and open Back up.')}); return
        modes = [mode for mode in ('create', 'resume', 'restore') if mode in state.get('modes', [])]
        if modes == ['create']:
            self.form(state, 'create'); return          # a fresh USB: nothing to choose
        a.clear('Set up wallet')
        card = a.card(None, width=520, centre=True)
        wallet = state.get('wallet') or {}
        if wallet.get('evmAddress'): a.text(card, wallet['evmAddress'], 11, INK, mono=True)
        for mode, label in [('create', 'Create a new wallet'), ('resume', 'Continue setup'), ('restore', 'Restore from backup')]:
            if mode in modes:
                a.button(card, label, lambda m=mode: self.form(state, m), True).pack(fill='x', pady=8)
        if not modes: a.text(card, 'These files need a check first. Nothing will be replaced.', color=WARN)
        a.button(card, 'Back up', lambda: a.show('Recovery'), compact=True)

    def form(self, state, mode):
        a = self.app
        if not glass(a): return PlainSetup.form(self, state, mode)
        a.wipe(); a.mode = 'setup-form'; a.clear('')
        create = mode == 'create'; st = a.stage
        card = a.card(None, width=600, centre=True)
        a.picture(card, 'logo-120')
        a.text(card, 'Create a password' if create else 'Enter your password', 22, INK, True)
        a.text(card, 'It locks your wallet on this USB.' if create else 'The password you chose for this wallet.')
        a.entry(card, None, a.passphrase)
        if create:
            hint = a.text(card, '16 characters or more', 11, FAINT)
            def strength(*_):
                if not hint.winfo_exists():
                    try: a.passphrase.trace_remove('write', trace[0])
                    except (tk.TclError, IndexError): pass
                    return
                count = len(a.passphrase.get())
                hint.configure(text='%d more to go' % (16 - count) if 0 < count < 16 else 'Good to go' if 16 <= count <= 256 else '16 characters or more',
                               fg=GOOD if 16 <= count <= 256 else FAINT)
            trace = [a.passphrase.trace_add('write', strength)]
            a.entry(card, 'Repeat password', a.confirmation)
        a.text(card, SCOPE)
        a.check(card, CONSENT, self.enrollment_consent, 'Approve setup (tick)')
        viewing = None
        if state.get('files', {}).get('viewing') == 'present':
            a.text(card, VIEWING_EXISTING)
        else:
            a.check(card, VIEWING_ENABLE, self.viewing_enabled, 'Viewing access (tick)')
            a.text(card, DISCLOSURE)
            viewing = a.group(card)         # the separate passphrase and its approval appear here once the tick is set
        def run():
            payload, problem = setup_payload(self, state, mode)
            if problem: a.message.set(problem); return
            if not payload['password']: payload.clear(); a.message.set('Enter your password.'); return
            a.call(payload, self.result)
        submit = a.button(card, {'create': 'Create wallet', 'resume': 'Continue', 'restore': 'Restore wallet'}[mode], run, True).pack(fill='x', pady=8)
        a.button(card, 'Cancel', a.cancel, compact=True)
        if viewing is None: return
        generation = a.generation
        def sync(*_):
            if generation != a.generation or not viewing.alive:
                try: self.viewing_enabled.trace_remove('write', watch[0])
                except (tk.TclError, IndexError, ValueError): pass
                return
            wanted = bool(self.viewing_enabled.get())
            if a.busy or wanted == bool(viewing.children): return
            if wanted:
                since = len(st.focusables)
                a.entry(viewing, 'Separate viewing passphrase (at least 12 characters)', self.viewing_password)
                a.entry(viewing, 'Confirm viewing passphrase', self.viewing_confirmation)
                a.check(viewing, VIEWING_CONSENT, self.viewing_consent, 'Approve viewing (tick)')
                st.focus_before(submit, since)
            else:
                for child in list(viewing.children): child.destroy()
                st.forget_dead()
                self.viewing_password.set(''); self.viewing_confirmation.set(''); self.viewing_consent.set(False)
            a.trace()
        watch = [self.viewing_enabled.trace_add('write', sync)]
        sync()

    def result(self, reply):
        a = self.app
        if not glass(a): return PlainSetup.result(self, reply)
        a.wipe(); a.mode = 'setup-result'
        state = reply.get('setup') or {}; verified = reply.get('ok') is True and state.get('verified') is True
        a.clear('')
        card = a.card(None, width=560, centre=True)
        a.picture(card, 'logo-120')
        a.text(card, 'Wallet ready' if verified else 'Setup needs attention', 22, INK, True)
        if verified: a.text(card, 'Your wallet and its encrypted backup are on this USB.')
        for step in state.get('completed', []):
            if isinstance(step, dict) and step.get('state') == 'verified' and step.get('stage') in STAGES:
                a.pair(card, STAGES[step['stage']], 'verified', GOOD)
        shown = str(reply.get('message') or reply.get('error') or 'Inspect existing files before continuing.')[:2048]
        a.text(card, shown, color=None if verified else WARN)
        if a.message.get() == shown: a.message.set('')      # the card already says it; do not repeat it in the status line
        if verified:
            a.button(card, 'Done', lambda: a.refresh('Home'), True).pack(fill='x', pady=8)
        else:
            a.button(card, 'Try again', self.begin, True).pack(fill='x', pady=8)
            a.button(card, 'Home', lambda: a.refresh('Home'), compact=True)


class PlainNavigation:
    """The four destinations on plain Tk widgets (Hinkal-only desktop)."""
    def show(self, section, inventory_ready=False):
        if self.busy: return
        if section not in ('Home', 'Requests', 'Wallet', 'Recovery'):
            return self._legacy_show(section, inventory_ready) if hasattr(self, 'hinkal_recipient') else self._legacy_show(section)
        self.wipe(); self.mode = 'section'; self.clear({'Home': 'Your offline workspace', 'Requests': 'Ready for review',
            'Wallet': 'Your wallet', 'Recovery': 'Recovery & tools'}[section], 'Spending keys stay offline')
        for name, button in self.navigation.items(): button.configure(bg=COLORS['accentBackground'] if name == section else COLORS['background'])
        if section == 'Home':
            card = self.card('Ready when you are', 'Prepare online. Review offline. Return the signed result.')
            self.text(card, 'This workspace never submits a transaction. Requests remain untrusted until their exact terms pass review.')
            self.button(card, 'Review requests', lambda: self.refresh('Requests'), True).pack(side='left', padx=(0, 12), pady=8)
            self.button(card, 'Set up wallet', self.setup.begin).pack(side='left', pady=8)
            card = self.card('Local status')
            files = self.inventory.get('files', {})
            pending = sum(1 for name, state in files.items() if name.startswith('unsigned-') and state == 'present')
            self.text(card, str(pending) + ' request files detected' if files else 'Refresh to inspect this USB')
            self.text(card, 'Balances and incoming payments cannot be refreshed offline. Check verified activity in the online dapp.')
            self.button(card, 'Refresh local status', lambda: self.refresh('Home')).pack(anchor='w', pady=8)
        elif section == 'Requests':
            files = self.inventory.get('files', {})
            routes = [('unsigned-hinkal-payment.json', 'Private payment', 'hinkal-payment'), ('unsigned-hinkal-swap.json', 'Private swap', 'hinkal-swap')]
            if hasattr(self, 'hinkal_recipient'):
                routes += [('unsigned-trade-request.json', 'Ethereum payment or swap', 'trade'), ('unsigned-weth-conversion.json', 'ETH / WETH conversion', 'weth-conversion'), ('unsigned-robinhood-transfer.json', 'Robinhood Chain payment', 'robinhood-transfer'),
                    ('unsigned-hinkal-eth-deposit.json', 'Private ETH deposit', 'hinkal-eth-deposit'), ('unsigned-hinkal-usdc-deposit.json', 'Private USDC deposit', 'hinkal-usdc-deposit'),
                    ('unsigned-hinkal-withdrawal.json', 'Private withdrawal', 'hinkal-withdrawal'), ('unsigned-cctp-direct-request.json', 'USDC bridge', 'cctp-direct')]
            found = False
            for filename, label, scope in routes:
                state = files.get(filename)
                if state in (None, 'missing'): continue
                found = True; card = self.card(label, 'Detected file · terms not yet verified')
                self.text(card, filename, 11, mono=True)
                if state == 'present':
                    self.button(card, 'Review exact terms', lambda s=scope: self.inspect_cctp(False) if s == 'cctp-direct' else self.inspect(s), True).pack(anchor='w', pady=8)
                else: self.text(card, 'Unreadable or invalid file. Preserve it and open Recovery.', color=COLORS['warning'])
            if not found:
                card = self.card('No supported requests detected')
                self.text(card, 'Save the exact request from the dapp to this exchange USB, then refresh. No signature is created by detecting a file.')
            card = self.card('Request tools')
            self.button(card, 'Refresh requests', lambda: self.refresh('Requests'), True).pack(anchor='w', pady=8)
            for label in (('Payments', 'Swaps', 'Private funds', 'Public Ethereum', 'Bridges') if hasattr(self, 'hinkal_recipient') else ('Payments', 'Swaps')):
                self.button(card, label, lambda s=label: self.show(s)).pack(side='left', padx=(0, 8), pady=8)
        elif section == 'Wallet':
            card = self.card('One setup. Your offline identity.')
            wallet = self.inventory.get('wallet') or {}
            if wallet.get('owner'): self.text(card, wallet['owner'], 12, mono=True)
            self.text(card, 'Create, resume or restore your wallet. Verify the encrypted backup and set up Hinkal in one guided session.')
            self.button(card, 'Set up wallet', self.setup.begin, True).pack(anchor='w', pady=8)
            self.text(card, 'Use a distinct viewing passphrase online. Your wallet passphrase belongs only in this offline workspace.')
            if hasattr(self, 'customer_enrollment'): self.customer_enrollment.card()
        else:
            card = self.card('Protect your recovery')
            self.text(card, 'Keep a separate encrypted backup. A backup on this USB does not protect against losing the device.')
            self.button(card, 'Restore or resume setup', self.setup.begin, True).pack(anchor='w', pady=8)
            self.button(card, 'Verify encrypted backup', lambda: self.vault_form('check-backup')).pack(anchor='w', pady=8)
            self.button(card, 'Inspect exchange files', lambda: self.refresh('Files')).pack(anchor='w', pady=8)
            self.button(card, 'Advanced wallet tools', lambda: self._legacy_show('Wallet')).pack(anchor='w', pady=8)
            self.text(card, 'An interrupted operation may already have written a result. Inspect it before retrying; never resubmit an uncertain transaction automatically.')


class WorkspaceNavigation(PlainNavigation):
    """Four primary destinations; existing exact transaction handlers unchanged."""
    def show(self, section, inventory_ready=False):
        if not glass(self): return PlainNavigation.show(self, section, inventory_ready)
        if self.busy: return
        if section not in ('Home', 'Requests', 'Wallet', 'Recovery'):
            return self._legacy_show(section, inventory_ready) if hasattr(self, 'hinkal_recipient') else self._legacy_show(section)
        self.wipe(); self.mode = 'section'
        self.clear({'Home': 'Home', 'Requests': 'Requests', 'Wallet': 'Wallet', 'Recovery': 'Back up'}[section])
        self.mark_section(section)
        files = self.inventory.get('files', {})
        wallet = self.inventory.get('wallet') or {}
        combined = hasattr(self, 'hinkal_recipient')
        waiting = [row for row in REQUESTS if files.get(row[0]) == 'present' and (combined or row[2] in HINKAL_ONLY)]
        if section == 'Home':
            card = self.card(None, centre=True)
            self.picture(card, 'logo-120')
            if waiting:
                self.text(card, '1 request to sign' if len(waiting) == 1 else '%d requests to sign' % len(waiting), 22, INK, True)
                self.button(card, 'Review', lambda: self.refresh('Requests'), True)
            elif wallet.get('owner') or not files:
                self.text(card, 'Ready to sign', 22, INK, True)
                self.text(card, 'Save a request from the dapp to this USB.')
                self.button(card, 'Check for requests', lambda: self.refresh('Requests'), True).pack(side='left')
                if not wallet.get('owner'): self.button(card, 'Set up wallet', self.setup.begin).pack(side='left')
            else:
                self.text(card, 'Welcome', 22, INK, True)
                self.text(card, 'Create your wallet to start.')
                self.button(card, 'Set up wallet', self.setup.begin, True)
            if waiting:
                # What is waiting, at a glance. Opening one always goes through Review.
                self.text(self.body, 'Waiting to sign', 15, INK, True).gap = 8
                card = self.card(None, pad=14)
                for _filename, label, _scope, coin, test in waiting[:6]:
                    self.line(card, label, 'Test request' if test else 'Ready to review', picture='coin-%s-44' % coin)
            self.text(self.body, 'This USB', 15, INK, True).gap = 8
            card = self.card(None)
            self.pair(card, 'Requests', '%d waiting' % len(waiting) if files else 'Not checked yet')
            self.pair(card, 'Wallet', short_address(wallet['owner']) if wallet.get('owner') else 'Not set up' if files else 'Not checked yet', mono=bool(wallet.get('owner')))
            if files: self.pair(card, 'Backup', 'On this USB' if files.get('vault-multi-backup.json') == 'present' else 'None yet', GOOD if files.get('vault-multi-backup.json') == 'present' else WARN)
            self.pair(card, 'Network', 'Offline', GOOD)
            self.pair(card, 'Prices and balances', 'In the dapp')
        elif section == 'Requests':
            found = False
            card = None
            for filename, label, scope, coin, test in REQUESTS:
                state = files.get(filename)
                if state in (None, 'missing') or not (combined or scope in HINKAL_ONLY): continue
                if card is None: card = self.card(None, pad=18)
                found = True
                if state == 'present':
                    self.line(card, label, 'Test' if test else 'Ready', 'Review exact terms' if test else 'Review',
                              lambda s=scope: self.inspect_cctp(False) if s == 'cctp-direct' else self.inspect(s), True, 'coin-%s-44' % coin)
                else: self.line(card, label, 'This file cannot be read. Keep it and open Back up.', picture='coin-%s-44' % coin)
            if not found:
                card = self.card(None, centre=True)
                self.text(card, 'No requests', 20, INK, True)
                self.text(card, 'Save one from the dapp to this USB.')
            self.button(self.body, 'Refresh', lambda: self.refresh('Requests'), not found, compact=True).pack(side='left')
            self.button(self.body, 'More', lambda: self.more(), compact=True).pack(side='left')
        elif section == 'Wallet':
            card = self.card(None, pad=18)
            if wallet.get('owner'):
                self.line(card, 'Ethereum', wallet['owner'], picture='coin-eth-44', mono=True)
                self.line(card, 'Password', 'Check that you remember it', 'Check', lambda: self.vault_form('check'))
            else:
                self.line(card, 'No wallet yet', 'One password creates it.', 'Set up wallet', self.setup.begin, True)
            if hasattr(self, 'customer_enrollment'): self.customer_enrollment.card()
        else:
            card = self.card(None, pad=18)
            self.text(card, 'Your encrypted backup is on this USB. Keep a copy on a second USB.').gap = 14
            self.line(card, 'Check backup', 'Tests the backup with your password', 'Check', lambda: self.vault_form('check-backup'), True)
            self.line(card, 'Restore or continue setup', 'Uses the backup on this USB', 'Restore', self.setup.begin)
            self.line(card, 'Files', 'What is on this USB', 'Files', lambda: self.refresh('Files'))
            self.line(card, 'Advanced', 'Vault and private account tools', 'Advanced', lambda: self._legacy_show('Wallet'))

    def more(self):
        """Open a request by type when it was not listed."""
        self.wipe(); self.mode = 'section'; self.clear('Requests')
        self.mark_section('Requests')
        card = self.card('Open by type', pad=18)
        for label in (('Payments', 'Swaps', 'Private funds', 'Public Ethereum', 'Bridges') if hasattr(self, 'hinkal_recipient') else ('Payments', 'Swaps')):
            self.line(card, label, '', 'Open', lambda s=label: self.show(s))
        self.button(self.body, 'Back', lambda: self.refresh('Requests'), compact=True)

    def refresh(self, section='Requests'):
        def received(reply):
            if reply.get('ok') is True and isinstance(reply.get('dashboard'), dict) and isinstance(reply['dashboard'].get('files'), dict):
                self.inventory = reply['dashboard']; self.show(section, inventory_ready=True)
            else:
                self.inventory = {}; self.message.set(reply.get('error', 'Inventory unavailable.'))
        self.call({'action': 'dashboard'}, received)
