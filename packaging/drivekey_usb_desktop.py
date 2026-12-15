#!/usr/bin/python3
"""Combined Ethereum/Hinkal offline desktop derived from the existing Hinkal desktop.
Only the fixed combined broker can process requests; spending keys remain offline.
The glass interface is presentation only: every review is validated by the same checks as before.
The key terms and every warning are on the review card; every exact field is listed under Details.
"""
import datetime as dt
import json
import os
from pathlib import Path
import queue
import re
import resource
import subprocess
import sys
import threading
import tkinter as tk
from drivekey_hinkal_enrollment import HinkalEnrollmentPanel
from drivekey_customer_enrollment import CustomerEnrollmentPanel
from drivekey_glass import GlassDesktop, INK, SOFT, FAINT, GOOD, WARN, BAD, short_address
from drivekey_setup import GuidedSetupPanel, WorkspaceNavigation
from drivekey_hinkal_viewing import HinkalViewingPanel
from drivekey_hinkal_recipient import HinkalRecipientPanel
from drivekey_hinkal_transaction import valid_hinkal_terms_review, valid_hinkal_usdc_deposit_review, valid_hinkal_eth_deposit_review, hinkal_gross_review_labels, valid_hinkal_recovery_review, valid_owned_self_hinkal_review, valid_owned_self_transaction_review
from drivekey_hinkal_transaction import SELF_PROOF_SCOPES, SELF_TRANSACTION_SCOPES
from drivekey_usb_transaction import valid_public_terms_review, public_sign_payload, public_review_rows
from drivekey_cctp_transaction import valid_cctp_terms_review
from drivekey_robinhood_transaction import valid_robinhood_terms_review, robinhood_sign_payload, robinhood_review_rows, robinhood_expired_notice

WORKER = ['/usr/bin/python3', '-I', '-B', '/opt/drivekey/drivekey-candidate-broker.py']
FG, MUTED = INK, SOFT
TITLES = {'Home': 'Home', 'Wallet': 'Wallet tools', 'Payments': 'Private payments', 'Swaps': 'Private swaps', 'Private funds': 'Private funds', 'Public Ethereum': 'Ethereum', 'Bridges': 'USDC bridge', 'Files': 'Files'}
SECTIONS = ('Home', 'Wallet', 'Payments', 'Swaps', 'Private funds', 'Public Ethereum', 'Bridges', 'Files')
SELF_SWAP_LABELS = [('direction', 'Swap direction'), ('asset', 'Input token'), ('outputAsset', 'Output token'),
                    ('inputAmountBaseUnits', 'Swap input (base units)'), ('lifiFeeBaseUnits', 'LI.FI fee (base units)'),
                    ('quotedOutputBaseUnits', 'Quoted output (base units)'), ('minimumOutputBaseUnits', 'Minimum output (base units)'),
                    ('adapter', 'LI.FI adapter'), ('routeCalldataHash', 'LI.FI route hash')]
VAULT_ACTIONS = {'create': ('Create vault', 'Create vault'), 'check': ('Check password', 'Check password'), 'backup': ('Make backup', 'Make backup'),
                 'check-backup': ('Check backup', 'Check backup'), 'restore': ('Restore backup', 'Restore backup')}
# Short words for the headline of a review. Display only: validators read the untouched review.
VERBS = {'swap': 'Swap', 'payment': 'Send', 'send': 'Send', 'transfer': 'Send', 'approval': 'Allow spending', 'revocation': 'Remove allowance',
         'approve-exact': 'Allow spending', 'revoke-before-approval': 'Remove allowance',
         'deposit': 'Deposit', 'withdrawal': 'Withdraw', 'hinkal-payment': 'Send privately', 'hinkal-swap': 'Swap privately',
         'hinkal-withdrawal': 'Withdraw', 'hinkal-eth-deposit': 'Deposit', 'hinkal-usdc-deposit': 'Deposit'}
COINS = {'eth': 'eth', 'weth': 'eth', 'usdc': 'usdc', 'usdg': 'usdg', 'sol': 'sol', 'dai': 'dai', 'link': 'link', 'uni': 'uni', 'aave': 'aave', 'btc': 'btc', 'wbtc': 'btc'}
EXACT = re.compile(r'0x[0-9a-fA-F]{40}|0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{32,44}')     # addresses and hashes are set in the fixed-width face
# Requests whose signer can put an earlier, finished signed file of a different request aside (rename only; never signs, never deletes).
SET_ASIDE_SCOPES = ('hinkal-eth-deposit', 'hinkal-usdc-deposit', 'hinkal-payment', 'hinkal-swap', 'hinkal-withdrawal')
SET_ASIDE_NOTE = 'An earlier signed file for a different request is on this USB. It will be kept under a new name.'


def review_summary(review, scope):
    """Decoration for a review card: its verb, coin picture and chain badge. Presentation only.
    The key terms themselves are chosen by each review method from the exact rows; nothing here decides what is shown."""
    if not isinstance(review, dict): return {}
    text = lambda key: review[key] if isinstance(review.get(key), str) and 0 < len(review[key]) <= 200 else None
    first = lambda *keys: next((text(key) for key in keys if text(key)), None)
    action = text('action') or scope
    # An approval that sets the allowance to zero removes a permission: the headline says so. The review itself is untouched.
    # Only when the reviewed amount is zero as well: a non-zero approval is never headed as a removal.
    zero = text('baseUnits') == '0' if 'baseUnits' in review else bool(re.fullmatch(r'0(?:\.0+)? USDC', text('amount') or ''))
    if action == 'approval' and zero and (text('allowanceAction') == 'Revoke allowance' or text('approval') == 'Revoke USDC allowance'): action = 'revocation'
    amount = first('amount', 'recipientAmount', 'depositAmount', 'inputDebit', 'totalDebit')
    unit = text('inputAsset') or text('asset')
    if amount and ' ' not in amount and unit and len(unit) <= 6: amount = amount + ' ' + unit   # bare number: name its token
    symbol = (amount.split()[-1] if amount and ' ' in amount else text('asset') or '').strip()
    fee = first('maximumFee', 'maximumTotal', 'maximumGas', 'totalFee', 'maximumTotalFee', 'maximumNetworkFee')
    if not fee and text('maximumFeeETH'): fee = text('maximumFeeETH') + ' ETH'
    summary = {'verb': VERBS.get(action, VERBS.get(scope, (action[:1].upper() + action[1:]) if action else 'Request')),
               'amount': amount, 'symbol': symbol,
               'to': first('recipient', 'destination', 'publicRecipient', 'depositContract', 'approvedSpender'),
               'receive': first('minimumReceived', 'minimumNetOutput'),
               'fee': fee,
               'chain': 'sol' if 'solana' in (text('network') or '').lower() else None if 'robinhood' in (text('network') or '').lower() else 'eth'}
    summary['coin'] = COINS.get(symbol.lower()) if len(symbol) <= 6 else None
    return summary


class UsbDesktop(GlassDesktop, WorkspaceNavigation):
    def __init__(self, root, stage=None):
        self.root, self.profile = root, 'multi'
        self.busy, self.mode, self.generation = False, 'section', 0
        self.buttons, self.results, self.inventory = [], queue.Queue(), {}
        self.passphrase, self.confirmation = tk.StringVar(root), tk.StringVar(root)
        self.message = tk.StringVar(root, '')
        self.hinkal_enrollment, self.hinkal_viewing = HinkalEnrollmentPanel(self), HinkalViewingPanel(self)
        self.hinkal_recipient = HinkalRecipientPanel(self)
        self.setup = GuidedSetupPanel(self)
        self.customer_enrollment = CustomerEnrollmentPanel(self)
        self.review = None
        root.title('DriveKey Ethereum / Solana + Hinkal · Offline')
        # The launcher already sized the window to the whole screen and passes its stage in: keep that size.
        # (Resetting it to 1280x800 here left the interface in the top-left corner of any larger display.)
        if stage is None: root.geometry('1280x800')
        root.minsize(800, 600)
        self.build_glass(root, stage)
        root.protocol('WM_DELETE_WINDOW', self.shutdown)
        root.bind('<Escape>', lambda _: self.cancel())
        self.show('Home'); root.after(80, self.poll)

    def wipe(self):
        self.passphrase.set(''); self.confirmation.set(''); self.review = None
        self.setup.clear(); self.customer_enrollment.clear()
        self.hinkal_enrollment.clear(); self.hinkal_viewing.clear(); self.hinkal_recipient.clear()

    def select_profile(self, profile):
        if profile != 'multi': raise ValueError('Hinkal vault only')

    def _legacy_show(self, section, inventory_ready=False):
        if self.busy or section not in SECTIONS: return
        self.wipe()
        self.mode = 'section'; self.clear(TITLES[section])
        self.mark_section({'Home': 'Home', 'Wallet': 'Recovery', 'Files': 'Recovery'}.get(section, 'Requests'))
        if section in ('Payments', 'Swaps', 'Private funds') and not inventory_ready:
            self.refresh(section); return
        files = self.inventory.get('files', {})
        if section == 'Home':
            card = self.card('Unfunded acceptance candidate')
            self.text(card, 'Real-fund release acceptance is incomplete. Keep existing wallets and releases separate. Only requests matching the installed Ethereum, Hinkal or direct Circle CCTP policy can proceed to approval.', color=WARN)
            self.button(card, 'Refresh', self.refresh, True).pack(anchor='w', pady=8)
        elif section == 'Wallet':
            card = self.card('Vault')
            self.text(card, 'Nothing here replaces an existing vault.')
            for action, label in [('create', 'Create new vault'), ('check', 'Verify vault passphrase'), ('backup', 'Create encrypted backup'),
                                  ('check-backup', 'Verify backup'), ('restore', 'Restore backup to empty target')]:
                self.line(card, label, '', 'Open', lambda action=action: self.vault_form(action))
            self.hinkal_enrollment.card(); self.hinkal_viewing.card(); self.hinkal_recipient.card()
        elif section in ('Payments', 'Swaps'):
            scope = 'hinkal-payment' if section == 'Payments' else 'hinkal-swap'
            card = self.card('Private payment' if section == 'Payments' else 'Private swap')
            self.text(card, 'Open the request saved on this USB.')
            self.button(card, 'Inspect USB request', lambda: self.inspect(scope), True).pack(anchor='w', pady=8)
            if section == 'Payments' and files.get('unsigned-owned-self-hinkal-payment.json') == 'present':
                self.button(card, 'Inspect unfunded Self request', lambda: self.inspect('owned-self-hinkal-payment')).pack(anchor='w', pady=8)
            if section == 'Payments' and files.get('owned-self-hinkal-transaction-context.json') == 'present':
                self.button(card, 'Review unfunded gas transaction', lambda: self.inspect('owned-self-hinkal-transaction')).pack(anchor='w', pady=8)
            if section == 'Swaps' and files.get('unsigned-owned-self-hinkal-swap.json') == 'present':
                self.button(card, 'Inspect unfunded Self swap', lambda: self.inspect('owned-self-hinkal-swap')).pack(anchor='w', pady=8)
            if section == 'Swaps' and files.get('owned-self-hinkal-swap-transaction-context.json') == 'present':
                self.button(card, 'Review unfunded swap gas transaction', lambda: self.inspect('owned-self-hinkal-swap-transaction')).pack(anchor='w', pady=8)
        elif section == 'Private funds':
            card = self.card('Deposits and withdrawals')
            self.button(card, 'Inspect ETH deposit', lambda: self.inspect('hinkal-eth-deposit'), True).pack(anchor='w', pady=8)
            self.button(card, 'Inspect USDC deposit step', lambda: self.inspect('hinkal-usdc-deposit')).pack(anchor='w', pady=8)
            self.button(card, 'Inspect ETH / USDC withdrawal', lambda: self.inspect('hinkal-withdrawal')).pack(anchor='w', pady=8)
            if files.get('unsigned-owned-self-hinkal-withdrawal.json') == 'present':
                self.button(card, 'Inspect unfunded Self withdrawal', lambda: self.inspect('owned-self-hinkal-withdrawal')).pack(anchor='w', pady=8)
            if files.get('owned-self-hinkal-withdrawal-transaction-context.json') == 'present':
                self.button(card, 'Review unfunded withdrawal gas transaction', lambda: self.inspect('owned-self-hinkal-withdrawal-transaction')).pack(anchor='w', pady=8)
        elif section == 'Public Ethereum':
            card = self.card('Payments and swaps')
            self.button(card, 'Inspect trade or payment request', lambda: self.inspect('trade'), True).pack(anchor='w', pady=8)
            self.button(card, 'Inspect ETH / WETH conversion', lambda: self.inspect('weth-conversion')).pack(anchor='w', pady=8)
        elif section == 'Bridges':
            card = self.card('Ethereum ↔ Solana USDC')
            self.button(card, 'Inspect bridge transaction', lambda: self.inspect_cctp(False), True).pack(anchor='w', pady=8)
            self.button(card, 'Inspect Solana public account request', lambda: self.inspect_cctp(True)).pack(anchor='w', pady=8)
        else:
            card = self.card('Files on this USB')
            for name, state in files.items(): self.pair(card, name, state, GOOD if state == 'present' else FAINT, mono=True)
            self.button(card, 'Refresh', self.refresh, True).pack(anchor='w', pady=8)

    def cancel(self):
        if not self.busy: self.show('Home')

    def _legacy_refresh(self, section='Files'):
        def received(reply):
            if reply.get('ok') is True and isinstance(reply.get('dashboard'), dict) and isinstance(reply['dashboard'].get('files'), dict):
                self.inventory = reply['dashboard']; self.show(section, inventory_ready=True)
            else:
                self.inventory = {}; self.message.set(reply.get('error', 'Inventory unavailable.'))
        self.call({'action': 'dashboard'}, received)

    def vault_form(self, action):
        title, verb = VAULT_ACTIONS.get(action, ('Vault', 'Continue'))
        self.wipe(); self.mode = 'vault-' + action; self.clear(title)
        card = self.card(None, width=480, centre=True)
        self.text(card, 'Enter your password. Existing files are never replaced.')
        self.entry(card, None, self.passphrase)
        if action == 'create': self.entry(card, 'Repeat password', self.confirmation)
        def submit():
            if not self.passphrase.get(): self.message.set('Enter your password.'); return
            payload = {'scope': 'hinkal-vault', 'action': action, 'password': self.passphrase.get()}
            if action in ('create', 'restore'): payload['consent'] = True
            if action == 'create': payload['confirmation'] = self.confirmation.get()
            self.call(payload, self.result)
        self.button(card, verb, submit, True).pack(fill='x', pady=8)
        self.button(card, 'Cancel', self.cancel, compact=True)

    def inspect(self, scope):
        self.wipe(); self.mode = scope + '-pending'
        self.call({'scope': scope, 'action': 'inspect'}, lambda reply: self.transaction_review(scope, reply))

    def inspect_cctp(self, auxiliary):
        self.wipe(); self.mode = 'cctp-review-pending'
        self.call({'scope': 'cctp-direct', 'action': 'inspect-auxiliary' if auxiliary else 'inspect'}, lambda reply: self.cctp_review(reply, auxiliary))

    def review_screen(self, title, scope, review, rows, approve, can_sign=True, approve_label='I approve these exact terms',
                      unavailable='Signing is not available. Keep the files as they are.', terms=(), warnings=(), banner=None, heading=None, aside=None):
        """One glass card. The key terms (amount with its unit, recipient or approved spender, network, minimum
        received, fee cap, deadline) and every warning are on the card above the single approve button, without
        opening anything. Every exact field, with its label, is one press away under Details. The keyboard starts
        on Details, so a stray Enter cannot approve."""
        summary = review_summary(review, scope)
        terms = [(label, str(value)) for label, value in terms if value is not None and str(value) != '']
        self.clear(title)
        card = self.card(None, width=680, centre=True)
        if banner: self.text(card, banner, 11, WARN, True)
        if summary.get('coin'): self.picture(card, 'coin-%s-88' % summary['coin'], 'coin-%s-34' % summary['chain'] if summary['chain'] else None)     # no chain badge art for Robinhood Chain: the network is named on the card
        self.text(card, heading or summary.get('verb') or 'Request', 13, SOFT)
        for index, (label, value) in enumerate(terms):
            if index == 0 and ' ' in value and len(value) <= 40: self.text(card, value, 27, INK, True)      # the amount with its unit
            else: self.pair(card, label, value, mono=bool(EXACT.fullmatch(value)))
        for warning in warnings:
            if warning: self.text(card, str(warning), 11, WARN)
        if card.children: card.children[-1].gap = 22
        if can_sign: main = self.button(card, approve_label, approve, True).pack(fill='x')
        else: main = self.text(card, unavailable, 12, WARN)
        if aside and not can_sign:
            self.text(card, SET_ASIDE_NOTE, 11)
            self.button(card, 'Put the earlier file aside', aside).pack(fill='x')
        state = {'card': None}
        def details(scroll=True):
            if state['card'] is not None:
                state['card'].destroy(); state['card'] = None; toggle.configure(text='Details'); self.trace(); return
            state['card'] = sheet = self.card('Details', width=760)
            for row in rows: self.text(sheet, row, 11, SOFT, mono=False)
            toggle.configure(text='Hide details')
            if scroll:
                # Bring the details into view, but never push the main action off the screen.
                st = self.stage; st.layout()
                st.scroll_by(max(0, min(sheet.y - st.top - st.unit(120), main.y - st.top - st.unit(12))))
            self.trace()
        toggle = self.button(card, 'Details', details, compact=True).pack(side='left')
        self.button(card, 'Cancel', self.cancel, compact=True).pack(side='left')
        self.stage.first = toggle
        if rows and not terms: details(scroll=False)

    def unlock_screen(self, fingerprint, submit, label='Sign'):
        self.clear('')
        card = self.card(None, width=600, centre=True)
        self.text(card, 'Enter your password', 19, INK, True)
        self.text(card, 'Approved fingerprint', 10, SOFT).gap = 2
        self.text(card, fingerprint, 11, INK, mono=True).gap = 14
        self.entry(card, None, self.passphrase)
        def unlock():
            # Nothing is sent, and the approved request is kept, while the password box is empty.
            if not self.passphrase.get(): self.message.set('Enter your password.'); return
            submit()
        self.button(card, label, unlock, True).pack(fill='x', pady=8)
        self.button(card, 'Cancel', self.cancel, compact=True)

    def cctp_review(self, reply, auxiliary):
        self.wipe(); self.mode = 'cctp-review'
        inspection = reply.get('inspection', {}) if isinstance(reply, dict) else {}
        review = inspection.get('review')
        if not isinstance(reply, dict) or reply.get('ok') is not True or not valid_cctp_terms_review(review, auxiliary):
            self.result({'ok': False, 'error': 'Bridge review is invalid or expired. No approval retained.'}); return
        rows = [key + ': ' + str(value) for key, value in review.items()]
        term = lambda label, key: (label, review.get(key))
        if auxiliary:
            terms = [term('Eventual amount (USDC base units)', 'eventualCanonicalUsdcBaseUnits'), term('Eventual recipient', 'eventualRecipient'),
                     term('Source', 'source'), term('Deadline', 'expiresAt')]
        else:
            terms = [term('Amount (USDC base units)', 'canonicalUsdcBaseUnits')]
            if review['operation'] in ('approval', 'revoke'):
                terms += [term('Approved spender', 'approvedSpender'), term('Approved amount (USDC base units)', 'approvedAmountBaseUnits')]
            else:
                terms += [term('Recipient', 'recipientOwner')]
                if review.get('recipientTokenAccount') != review.get('recipientOwner'): terms += [term('Recipient token account', 'recipientTokenAccount')]
            terms += [term('Source chain', 'sourceChain'), term('Destination chain', 'destinationChain'),
                      term('Maximum network fee (wei)', 'maximumNetworkFeeWei'), term('Maximum network fee (lamports)', 'maximumNetworkFeeLamports'),
                      term('Maximum rent (lamports)', 'maximumRentLamports'), term('Deadline', 'expiresAt')]
        operation = str(review['operation'])
        can_sign = inspection.get('canSign') is True
        if can_sign: self.review = dict(review)
        self.review_screen('Public account' if auxiliary else 'Bridge USDC', 'cctp-direct', review, rows, lambda: self.cctp_sign_form(auxiliary), can_sign,
                           terms=terms, warnings=[review.get('warning'), str(inspection.get('message', ''))[:1024]],
                           heading='Public account only' if auxiliary else operation[:1].upper() + operation[1:],
                           unavailable='Approval unavailable. Preserve and reconcile the existing files.')

    def cctp_sign_form(self, auxiliary):
        if not valid_cctp_terms_review(self.review, auxiliary): self.cancel(); return
        reviewed = dict(self.review); self.mode = 'cctp-approved'
        def submit():
            if not valid_cctp_terms_review(reviewed, auxiliary): self.cancel(); return
            payload = {'scope': 'cctp-direct', 'action': 'derive-auxiliary' if auxiliary else 'sign', 'fingerprint': reviewed['fingerprint'], 'consent': True, 'password': self.passphrase.get()}
            self.review = None; self.call(payload, self.result)
        self.unlock_screen(reviewed['fingerprint'], submit, 'Continue' if auxiliary else 'Sign')

    def recover_screen(self, title, scope, review, label='Verify and finish exports', heading='Recover saved exports',
                       note='The saved signature and proofs will be verified. Missing exports are restored from that exact result; no wallet unlock or new signature is requested.', aside=None):
        self.clear(title)
        if aside:
            # The saved result belongs to another request than the one on this USB: the signer would refuse to recover it
            # here, so only putting it aside is offered.
            card = self.card('Earlier saved result', width=600, centre=True)
            self.text(card, SET_ASIDE_NOTE)
            self.button(card, 'Put the earlier file aside', aside, True).pack(fill='x', pady=8)
            self.button(card, 'Cancel', self.cancel, compact=True); return
        card = self.card(heading, width=600, centre=True)
        self.text(card, note)
        self.text(card, review['fingerprint'], 10, INK, mono=True)
        recovery = {'scope': scope, 'action': 'recover', 'fingerprint': review['fingerprint'], 'consent': True}
        self.button(card, label, lambda: self.call(dict(recovery), self.result), True).pack(fill='x', pady=8)
        self.button(card, 'Cancel', self.cancel, compact=True)

    def set_aside_offer(self, scope, inspection, can_sign):
        """Offered only when the signer itself reports that an earlier, complete signed file of a different request
        blocks this one. Returns the action for the review card, or None: then nothing new is shown."""
        if can_sign or scope not in SET_ASIDE_SCOPES or inspection.get('canSetAside') is not True: return None
        return lambda: self.set_aside_form(scope)

    def set_aside_form(self, scope):
        """Asks once more, then sends the one fixed command. The signer renames the earlier files; it signs and deletes nothing."""
        self.wipe(); self.mode = scope + '-set-aside'; self.clear('Earlier signed file')
        card = self.card('Put the earlier file aside?', width=600, centre=True)
        self.text(card, SET_ASIDE_NOTE + ' Nothing is signed and nothing is deleted.')
        def done(reply):
            if reply.get('ok') is not True: self.result(reply); return
            note = str(reply.get('message') or 'The earlier file was put aside.')[:1024]
            def again(inspected):
                self.transaction_review(scope, inspected); self.message.set(note)     # the request is read again; the signer's answer stays in the status line
            self.wipe(); self.mode = scope + '-pending'
            self.call({'scope': scope, 'action': 'inspect'}, again)
        # A double click on the offer must never confirm: Cancel takes the main position, the confirming button sits
        # below it, and a press in the first moments after this screen appears is ignored.
        armed = []
        self.root.after(700, lambda: armed.append(True))
        def confirm():
            if armed: self.call({'scope': scope, 'action': 'set-aside', 'consent': True}, done)
        self.button(card, 'Cancel', self.cancel, True).pack(fill='x', pady=8)
        self.button(card, 'Put the earlier file aside', confirm).pack(fill='x', pady=8)

    def transaction_review(self, scope, reply):
        if scope in SELF_PROOF_SCOPES: return self.owned_self_review(scope, reply)
        if scope in SELF_TRANSACTION_SCOPES: return self.owned_self_transaction_review(scope, reply)
        if scope in ('trade', 'weth-conversion'): return self.public_transaction_review(scope, reply)
        if scope == 'robinhood-transfer': return self.robinhood_transfer_review(reply)
        if scope == 'hinkal-usdc-deposit': return self.usdc_deposit_review(reply)
        if scope == 'hinkal-eth-deposit': return self.public_deposit_review(scope, reply)
        self.wipe(); self.mode = scope + '-review'
        if reply.get('ok') is not True: self.result(reply); return
        inspection = reply.get('inspection', {}); review = inspection.get('review', {})
        if not isinstance(review, dict): self.result({'error': 'Invalid review.'}); return
        if inspection.get('canRecover') is True:
            if not valid_hinkal_recovery_review(review, scope): self.result({'error': 'Invalid saved-result review.'}); return
            # A saved result of another request is reported as recoverable too; only then does the signer offer to put it aside.
            self.recover_screen('Saved result', scope, review, aside=self.set_aside_offer(scope, inspection, inspection.get('canSign') is True)); return
        labels = {**hinkal_gross_review_labels(scope), 'recipient': 'Recipient', 'recipientAmount': 'Recipient amount', 'totalDebit': 'Action input (recipient + fees)', 'totalFee': 'Total fee',
                  'requestedRecipientAmount': 'Requested recipient amount', 'maximumTotalDebit': 'Maximum action input',
                  'maximumTotalFee': 'Maximum total fee', 'maximumFlatFee': 'Maximum relay fee', 'asset': 'Asset', 'pair': 'Pair',
                  'inputDebit': 'Input used', 'minimumNetOutput': 'Minimum received', 'minimumGrossOutput': 'Minimum gross output',
                  'relayFee': 'Relay fee', 'lifiFee': 'Swap fee', 'variableFeeBps': 'Variable fee (bps)', 'destination': 'Destination',
                  'owner': 'Wallet owner', 'contract': 'Hinkal contract', 'relay': 'Relay', 'expiresAt': 'Approval deadline',
                  'approvalExpiresAt': 'Approval deadline', 'verification': 'Verification', 'providerTrust': 'Provider trust', 'fingerprint': 'Fingerprint'}
        table = []
        for key, label in labels.items():
            if key in ('totalDebit', 'inputDebit') and 'netReduction' in review: continue
            value = review.get(key)
            if isinstance(value, str) and len(value) <= 512: table.append((key, label, value))
        # The network, worded as on the public card. Only for the one chain the validator accepts; otherwise no row is added.
        if review.get('chainId') == 1: table.append(('network', 'Network', 'Ethereum mainnet / chain 1'))
        rows = [label + ': ' + value for _, label, value in table]
        # On the card: the same rows the full list shows, picked by field. Amount first.
        card_keys = (('netReduction', 'inputDebit', 'pair', 'destination', 'network', 'minimumNetOutput', 'relayFee', 'lifiFee', 'maximumTotalFee', 'expiresAt', 'approvalExpiresAt')
                     if scope == 'hinkal-swap' else
                     ('recipientAmount', 'recipient', 'network', 'netReduction', 'totalDebit', 'totalFee', 'maximumTotalFee', 'maximumFlatFee', 'expiresAt', 'approvalExpiresAt'))
        terms = [(label, value) for wanted in card_keys for key, label, value in table if key == wanted]
        can_sign = inspection.get('canSign') is True and valid_hinkal_terms_review(review, scope)
        if can_sign: self.review = dict(review)
        self.review_screen({'hinkal-payment': 'Private payment', 'hinkal-swap': 'Private swap', 'hinkal-withdrawal': 'Private withdrawal'}.get(scope, 'Private request'),
                           scope, review, rows, lambda: self.sign_form(scope), can_sign, terms=terms, warnings=[str(inspection.get('message', ''))[:1024]],
                           unavailable='Signing unavailable. Preserve all files. An earlier attempt may have signed and must be reconciled; no automatic retry is permitted.',
                           aside=self.set_aside_offer(scope, inspection, can_sign))

    def owned_self_review(self, scope, reply):
        withdrawal = scope == 'owned-self-hinkal-withdrawal'
        swap = scope == 'owned-self-hinkal-swap'
        recipient = ('publicRecipient', 'Public recipient') if withdrawal else ('recipientInfo', 'Private recipient')
        title = 'Review unfunded Self ' + ('swap' if swap else 'withdrawal' if withdrawal else 'payment')
        local = 'The public source address pays local gas. This does not use a provider relay or authorize mainnet spending.'
        self.wipe(); self.mode = scope + '-review'
        if reply.get('ok') is not True: self.result(reply); return
        inspection = reply.get('inspection', {}); review = inspection.get('review', {})
        if inspection.get('canRecover') is True and valid_hinkal_recovery_review(review, scope):
            self.recover_screen(title, scope, review, 'Verify and finish exports', 'Local fork test only', local); return
        can_sign = inspection.get('canSign') is True and valid_owned_self_hinkal_review(review, scope=scope)
        table, warnings = [], [local]
        if can_sign:
            fields = SELF_SWAP_LABELS if swap else [('asset', 'Token'), recipient, ('recipientAmountBaseUnits', 'Recipient amount (base units)')]
            for key, label in [('owner', 'Source'), *fields, ('selectedGrossInputUnits', 'Selected inputs (base units)'), ('maximumGrossSelectedInputUnits', 'Selected-input ceiling (base units)'), ('ownChangeUnits', 'Own change (base units)'), ('expiresAt', 'Approval deadline'), ('fingerprint', 'Fingerprint')]:
                table.append((key, label, review[key]))
            warnings += ['Output is a private note for the source wallet. Hinkal relay and protocol fees: zero.' if swap else 'Note fees: zero.',
                         'The gas-paying transaction needs a separate offline approval after proof creation.']
            self.review = dict(review)
        rows = [label + ': ' + value for _, label, value in table]
        card_keys = (('inputAmountBaseUnits', 'direction', 'asset', 'outputAsset', 'minimumOutputBaseUnits', 'lifiFeeBaseUnits', 'expiresAt') if swap
                     else ('recipientAmountBaseUnits', 'asset', recipient[0], 'expiresAt'))
        terms = [(label, value) for wanted in card_keys for key, label, value in table if key == wanted]
        self.review_screen(title, scope, review if can_sign else {}, rows, lambda: self.sign_form(scope), can_sign, 'I approve these exact terms', terms=terms, warnings=warnings,
                           banner='Local fork test only', heading='Unfunded Self ' + ('swap' if swap else 'withdrawal' if withdrawal else 'payment'),
                           unavailable='Signing unavailable. Preserve the exact files; an earlier attempt may require reconciliation.')

    def owned_self_transaction_review(self, scope, reply):
        recipient = ('publicRecipient', 'Public recipient') if scope == 'owned-self-hinkal-withdrawal-transaction' else ('recipientInfo', 'Private recipient')
        swap = scope == 'owned-self-hinkal-swap-transaction'
        title = 'Review exact unfunded Self transaction'
        local = 'Ethereum chain 1, fixed Main contract, zero public ETH value. The source pays local gas. No mainnet submission is authorized.'
        self.wipe(); self.mode = scope + '-review'
        if reply.get('ok') is not True: self.result(reply); return
        inspection = reply.get('inspection', {}); review = inspection.get('review', {})
        if inspection.get('canRecover') is True and valid_hinkal_recovery_review(review, scope):
            self.recover_screen(title, scope, review, 'Verify and finish transaction export', 'Second approval: local fork only', local); return
        can_sign = inspection.get('canSign') is True and valid_owned_self_transaction_review(review, scope=scope)
        table, warnings = [], [local]
        if can_sign:
            fields = SELF_SWAP_LABELS if swap else [('asset', 'Token'), recipient, ('recipientAmountBaseUnits', 'Recipient amount (base units)')]
            for key, label in [('owner', 'Gas payer'), *fields, ('selectedGrossInputUnits', 'Full selected gross input (base units)'), ('ownChangeUnits', 'Own change (base units)'), ('contract', 'Main contract'), ('mainCodeHash', 'Main code hash'), ('nonce', 'Nonce (hex)'), ('gasLimit', 'Gas limit (hex)'), ('maxFeePerGas', 'Maximum fee per gas (wei, hex)'), ('maxPriorityFeePerGas', 'Maximum priority fee (wei, hex)'), ('maximumNetworkFeeWei', 'Maximum network debit (wei)'), ('minimumNativeReserveWei', 'Minimum native reserve (wei)'), ('expiresAt', 'Original approval deadline'), ('fingerprint', 'Transaction fingerprint')]:
                table.append((key, label, review[key]))
            warnings += ['Output is a private note for the source wallet. Hinkal relay and protocol fees: zero.' if swap else 'Note fees: zero.',
                         'Both proofs are verified before the offline key process. Online admission and explicit submission follow separately.']
            self.review = dict(review)
        rows = [label + ': ' + value for _, label, value in table]
        card_keys = (('inputAmountBaseUnits', 'direction', 'asset', 'outputAsset', 'minimumOutputBaseUnits', 'lifiFeeBaseUnits', 'maximumNetworkFeeWei', 'expiresAt') if swap
                     else ('recipientAmountBaseUnits', 'asset', recipient[0], 'maximumNetworkFeeWei', 'expiresAt'))
        terms = [(label, value) for wanted in card_keys for key, label, value in table if key == wanted]
        self.review_screen(title, scope, review if can_sign else {}, rows, lambda: self.sign_form(scope), can_sign, 'I approve this exact transaction', terms=terms, warnings=warnings,
                           banner='Second approval: local fork only', heading='Unfunded Self gas transaction',
                           unavailable='Signing unavailable. Preserve the files for reconciliation.')

    def usdc_deposit_review(self, reply):
        return self.public_deposit_review('hinkal-usdc-deposit', reply)

    def public_deposit_review(self, scope, reply):
        native = scope == 'hinkal-eth-deposit'
        valid = valid_hinkal_eth_deposit_review if native else valid_hinkal_usdc_deposit_review
        self.wipe(); self.mode = scope + '-review'
        inspection = reply.get('inspection', {}) if isinstance(reply, dict) else {}
        review = inspection.get('review')
        if not isinstance(reply, dict) or reply.get('ok') is not True or not valid(review):
            self.result({'ok': False, 'error': 'Deposit review is invalid or expired. No approval retained.'}); return
        rows = [key + ': ' + value for key, value in review.items()]
        terms = [('Amount', review['depositAmount'])]
        if review['action'] == 'deposit': terms += [('Deposit contract', review['depositContract']), ('Private recipient', review['privateRecipientInfo'])]
        else: terms += [('Approved spender', review['approvedSpender']), ('Permission (base units)', review['permissionBaseUnits'])]
        terms += [('Network', review['network']), ('Maximum network fee (wei)', review['maximumNetworkFeeWei']),
                  ('Maximum funding debit (wei)', review.get('maximumFundingDebitWei')), ('Deadline', review['expiresAt'])]
        can_sign = inspection.get('canSign') is True
        if can_sign: self.review = dict(review)
        self.review_screen('Private deposit', scope, review, rows, lambda: self.sign_form(scope), can_sign, terms=terms,
                           warnings=[str(inspection.get('message', ''))[:1024]], unavailable='Signing unavailable. Reconcile the existing response.',
                           aside=self.set_aside_offer(scope, inspection, can_sign))

    def public_transaction_review(self, scope, reply):
        self.wipe(); self.mode = scope + '-review'
        inspection = reply.get('inspection', {}) if isinstance(reply, dict) else {}
        review = inspection.get('review')
        if reply.get('ok') is not True or not valid_public_terms_review(review, scope):
            self.result({'ok': False, 'error': 'Public Ethereum review is invalid or expired. No approval retained.'}); return
        # Details list recipient/amount/limits first and retain every exact broker value.
        # Ordering and labels never alter the reviewed object or signed digest.
        table = public_review_rows(review)
        rows = [label + ': ' + value for _, label, value in table]
        # On the card: the same rows, picked by field. An approval names its spender and what the allowance becomes.
        approval = review.get('action') == 'approval'
        card_keys = ['amount', 'approvedSpender' if approval and 'approvedSpender' in review else 'recipient']
        if approval: card_keys += ['allowanceAction', 'approval']
        card_keys += ['network', 'minimumReceived', 'maximumFee', 'maximumFeeETH', 'maximumGas', 'deadlineUTC', 'approvalExpiresUTC', 'expiresAt']
        terms = [(label, value) for wanted in card_keys for key, label, value in table if key == wanted]
        warnings = [value for key, _, value in table if key in ('warning', 'identityWarning')]
        can_sign = inspection.get('canSign') is True
        if can_sign: self.review = dict(review)
        self.review_screen('Review', scope, review, rows, lambda: self.public_sign_form(scope), can_sign, terms=terms, warnings=warnings,
                           unavailable='Signing unavailable. Preserve the original request.')

    def public_sign_form(self, scope):
        if not valid_public_terms_review(self.review, scope): self.cancel(); return
        reviewed = dict(self.review); self.mode = scope + '-approved'
        def submit():
            try: payload = public_sign_payload(reviewed, scope, self.passphrase.get())
            except ValueError:
                self.cancel(); return
            self.review = None; self.call(payload, self.result)
        self.unlock_screen(reviewed['fingerprint'], submit)

    def robinhood_transfer_review(self, reply):
        """Robinhood Chain transfer of ETH, WETH or USDG: the same card as an Ethereum payment, with the network named on it."""
        scope = 'robinhood-transfer'
        self.wipe(); self.mode = scope + '-review'
        if reply.get('ok') is not True: self.result(reply); return      # the signer's own refusal, as for every other request
        inspection = reply.get('inspection', {})
        review = inspection.get('review') if isinstance(inspection, dict) else None
        expired = robinhood_expired_notice(inspection)
        if expired: self.result({'ok': False, 'error': expired}); return      # named like the signer's other refusals
        if not valid_robinhood_terms_review(review):
            self.result({'ok': False, 'error': 'Robinhood Chain review is invalid or expired. No approval retained.'}); return
        table = robinhood_review_rows(review)
        rows = [label + ': ' + value for _, label, value in table]
        terms = [(label, value) for wanted in ('amount', 'recipient', 'network', 'maximumFee', 'deadlineUTC') for key, label, value in table if key == wanted]
        warnings = [value for key, _, value in table if key in ('warning', 'identityWarning')]
        can_sign = inspection.get('canSign') is True
        if can_sign: self.review = dict(review)
        self.review_screen('Review', scope, review, rows, self.robinhood_sign_form, can_sign, terms=terms, warnings=warnings,
                           unavailable='Signing unavailable. Preserve the original request.')

    def robinhood_sign_form(self):
        if not valid_robinhood_terms_review(self.review): self.cancel(); return
        reviewed = dict(self.review); self.mode = 'robinhood-transfer-approved'
        def submit():
            try: payload = robinhood_sign_payload(reviewed, self.passphrase.get())
            except ValueError:
                self.cancel(); return
            self.review = None; self.call(payload, self.result)
        self.unlock_screen(reviewed['fingerprint'], submit)

    def sign_form(self, scope):
        valid = lambda review: valid_owned_self_transaction_review(review, scope=scope) if scope in SELF_TRANSACTION_SCOPES else valid_owned_self_hinkal_review(review, scope=scope) if scope in SELF_PROOF_SCOPES else valid_hinkal_usdc_deposit_review(review) if scope == 'hinkal-usdc-deposit' else valid_hinkal_eth_deposit_review(review) if scope == 'hinkal-eth-deposit' else valid_hinkal_terms_review(review, scope)
        if not valid(self.review): self.cancel(); return
        reviewed = dict(self.review); self.mode = scope + '-approved'
        def submit():
            if not valid(reviewed): self.cancel(); return
            payload = {'scope': scope, 'action': 'sign', 'fingerprint': reviewed['fingerprint'], 'consent': True, 'password': self.passphrase.get()}
            self.review = None; self.call(payload, self.result)
        self.unlock_screen(reviewed['fingerprint'], submit)

    def result(self, reply):
        self.wipe(); self.mode = 'result'; self.clear('')
        card = self.card('Completed locally' if reply.get('ok') is True else 'Operation stopped', width=600, centre=True)
        shown = str(reply.get('message') or reply.get('error') or 'Inspect saved files before continuing.')
        self.text(card, shown[:2048])
        status = getattr(self, 'message', None)
        if status is not None and status.get() == shown: status.set('')     # the card already says it; do not repeat it in the status line
        if reply.get('ok') is True and reply.get('resultFile'):
            self.text(card, 'Combined result for dapp import')
            self.text(card, str(reply['resultFile'])[:100], 12, mono=True)
        else:
            if reply.get('responseFile'): self.text(card, str(reply['responseFile'])[:100], 12, mono=True)
            if reply.get('proofFile'): self.text(card, str(reply['proofFile'])[:100], 12, mono=True)
        self.button(card, 'Home', lambda: self.show('Home'), True).pack(fill='x', pady=8)

    def call(self, payload, callback, quiet=False):
        if self.busy: payload.clear(); return False
        generation = self.generation; self.busy = True
        self.passphrase.set(''); self.confirmation.set('')
        self.hinkal_viewing.viewing_password.set(''); self.hinkal_viewing.viewing_confirmation.set('')
        # Bound the whole operation: isolated key preparation, view-only math,
        # backup/retention checks. This cannot extend the signed request expiry.
        operation_timeout = 420 if payload.get('scope') in ('hinkal-payment', 'hinkal-withdrawal', 'hinkal-swap') + SELF_PROOF_SCOPES + SELF_TRANSACTION_SCOPES and payload.get('action') in ('sign', 'recover') else 120
        if payload.get('scope') == 'setup': operation_timeout = 900
        self.setup.clear()
        encoded = json.dumps(payload); payload.clear()
        for button in self.buttons:
            if button.winfo_exists(): button.configure(state='disabled')
        self.message.set('Working. Keep the USB connected…')
        self.trace()
        def work():
            try:
                result = subprocess.run(WORKER, input=encoded, text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=operation_timeout, check=False)
                if len(result.stdout) > 131072: raise ValueError('Oversized reply')
                reply = json.loads(result.stdout)
                if not isinstance(reply, dict): raise ValueError('Invalid reply')
            except Exception: reply = {'ok': False, 'error': 'Operation interrupted. A file may have been saved. Inspect before retrying; nothing was retried automatically.'}
            self.results.put((generation, callback, reply))
        threading.Thread(target=work, daemon=True).start(); return True

    def poll(self):
        try:
            generation, callback, reply = self.results.get_nowait(); self.busy = False
            for button in self.buttons:
                if button.winfo_exists(): button.configure(state='normal')
            if generation == self.generation:
                self.message.set(reply.get('message') or reply.get('error') or ('' if reply.get('ok') is True else 'Stopped. Check the files before trying again.'))
                callback(reply)
            self.trace()
        except queue.Empty: pass
        self.root.after(80, self.poll)

    def shutdown(self):
        if self.busy: self.message.set('Wait for the active operation before shutdown.'); return
        self.wipe(); self.root.destroy()


def main():
    if sys.platform != 'linux' or os.getuid() != 1000 or sys.argv[1:] or resource.getrlimit(resource.RLIMIT_CORE) != (0, 0): raise ValueError('Guarded unprivileged offline session required')
    result = subprocess.run([*WORKER, '--diagnose'], text=True, capture_output=True, timeout=30, check=True)
    diagnostic = json.loads(result.stdout)
    if diagnostic.get('kind') != 'drivekey-usb-broker' or diagnostic.get('launchPassed') is not True or diagnostic.get('inputRead') is not False or diagnostic.get('fundingReady') is not False: raise ValueError('Combined USB startup check failed')
    root = tk.Tk(); UsbDesktop(root); root.mainloop()


if __name__ == '__main__': main()
