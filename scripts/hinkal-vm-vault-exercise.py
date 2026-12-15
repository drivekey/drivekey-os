"""Host-side OCR/input testing of the unchanged ISO's real desktop."""
import csv
import io
import json
import os
from pathlib import Path
import subprocess
import time
from PIL import Image, ImageOps

PASSWORD = 'synthetic-hinkal-2026'
VIEWING_PASSWORD = 'synthetic-viewing-2026'

class DesktopExercise:
    SCROLL_DOWN = (1273, 792)
    SCROLL_STEPS = 1
    def __init__(self, qmp, output):
        self.qmp, self.output, self.events = qmp, output, []

    def lines(self, page_mode):
        self.qmp.picture(self.output, 'current-screen')
        return self.ocr(self.output / 'current-screen.png', page_mode)

    def read_current_screen(self, page_mode):
        return self.ocr(self.output / 'current-screen.png', page_mode)

    def ocr(self, path, page_mode, x=0, y=0, scale=1):
        env = {**os.environ, 'OMP_THREAD_LIMIT': '1'}
        text = subprocess.check_output(
            ['/usr/bin/tesseract', str(path), 'stdout', '--psm', str(page_mode), 'tsv'],
            stderr=subprocess.DEVNULL, text=True, timeout=15, env=env,
        )
        groups = {}
        for row in csv.DictReader(io.StringIO(text), delimiter='\t'):
            word = row.get('text', '').strip()
            if not word: continue
            key = (row['block_num'], row['par_num'], row['line_num'])
            groups.setdefault(key, []).append((word, x + int(row['left']) / scale, y + int(row['top']) / scale,
                                               int(row['width']) / scale, int(row['height']) / scale))
        return list(groups.values())

    def primary_button_lines(self):
        # Read the actual visible button, improving OCR contrast only. The
        # original full-frame capture remains the evidence screenshot.
        original = Image.open(self.output / 'current-screen.png').convert('RGB')
        mask = Image.new('L', original.size)
        pixels = [255 if (abs(r-145) <= 2 and abs(g-167) <= 2 and abs(b-255) <= 2)
                  or (abs(r-163) <= 2 and abs(g-148) <= 2 and abs(b-255) <= 2)
                  or (r >= 245 and g >= 245 and b >= 245) else 0 for r, g, b in original.getdata()]
        mask.putdata(pixels)
        # Hovered navigation and the primary action can both use this color.
        # Split their separate horizontal bands instead of combining them into
        # one oversized box and discarding the actual action button.
        bands, start = [], None
        for y in range(original.height + 1):
            present = y < original.height and sum(
                pixels[y * original.width:(y + 1) * original.width]
            ) >= 40 * 255
            if present and start is None: start = y
            if not present and start is not None: bands.append((start, y)); start = None
        lines = []
        for index, (top, bottom) in enumerate(bands):
            if not 20 <= bottom - top <= 70: continue
            bounds = mask.crop((0, top, original.width, bottom)).getbbox()
            if not bounds or bounds[2] - bounds[0] < 40: continue
            box = (bounds[0], top, bounds[2], bottom)
            crop = ImageOps.autocontrast(ImageOps.grayscale(original.crop(box)))
            crop = ImageOps.expand(crop, border=12, fill=255)
            crop = crop.resize((crop.width * 3, crop.height * 3))
            path = self.output / ('button-ocr-' + str(index) + '.png'); crop.save(path)
            lines.extend(self.ocr(path, 7, box[0] - 12, box[1] - 12, 3))
        return lines

    def find(self, text, timeout=15):
        start = time.monotonic()
        def normalized(part):
            word = part.lower().strip(':.,;')
            return 'i' if word in ('|', 'l') else word
        wanted = [normalized(part) for part in text.split()]
        while time.monotonic() - start < timeout:
            try:
                # Run additional OCR modes only if the current frame needs them.
                for read in (lambda: self.lines(11), lambda: self.read_current_screen(6), self.primary_button_lines):
                    for words in read():
                        for start_at in range(len(words) - len(wanted) + 1):
                            selected = words[start_at:start_at + len(wanted)]
                            if [normalized(part[0]) for part in selected] == wanted:
                                return (text, min(w[1] for w in selected), min(w[2] for w in selected),
                                        max(w[1] + w[3] for w in selected), max(w[2] + w[4] for w in selected))
            except (OSError, subprocess.SubprocessError):
                pass
            time.sleep(.4)
        raise RuntimeError('Desktop text not found: ' + text)

    def click(self, x, y):
        self.qmp.command('input-send-event', {'events': [
            {'type': 'abs', 'data': {'axis': 'x', 'value': round(x * 32767 / 1280)}},
            {'type': 'abs', 'data': {'axis': 'y', 'value': round(y * 32767 / 800)}},
            {'type': 'btn', 'data': {'down': True, 'button': 'left'}}]})
        time.sleep(.08)
        self.qmp.command('input-send-event', {'events': [{'type': 'btn', 'data': {'down': False, 'button': 'left'}}]})
        time.sleep(.25)

    def button(self, text, scroll=False):
        for _ in range(20 if scroll else 1):
            try:
                line = self.find(text, timeout=2 if scroll else 15)
                self.click((line[1] + line[3]) / 2, (line[2] + line[4]) / 2); return
            except RuntimeError:
                if not scroll: raise
                # Actual visible scrollbar's down arrow in the 1280x800 guest.
                for _ in range(self.SCROLL_STEPS): self.click(*self.SCROLL_DOWN)
        raise RuntimeError('Button not found after scrolling: ' + text)

    def find_scrolling(self, text, *, scroll_steps=1):
        for _ in range(35):
            try: return self.find(text, timeout=2)
            except RuntimeError:
                for _ in range(scroll_steps): self.click(*self.SCROLL_DOWN)
        raise RuntimeError('Text not found after scrolling: ' + text)

    def secret(self, label, value):
        line = self.find(label)
        self.click(260, line[4] + 20)
        for char in value:
            if not (char.isascii() and (char.islower() or char.isdigit() or char == '-')): raise ValueError('Unsupported synthetic test character')
            self.qmp.key('minus' if char == '-' else char); time.sleep(.12)

    def operation(self, label, action, expected='Completed locally', wrong=False):
        self.button('Wallet')
        self.button(label)
        self.find('Encrypted vault operation')
        self.secret('Vault passphrase', PASSWORD + ('x' if wrong else ''))
        if action == 'create': self.secret('Repeat passphrase', PASSWORD)
        self.button('I approve: ' + action)
        self.find(expected, timeout=150)
        self.qmp.picture(self.output, 'result-' + action + ('-wrong' if wrong else ''))
        self.events.append({'action': action, 'wrongPassword': wrong, 'screen': expected})

def exercise(qmp, output, mode, ui=None):
    ui = ui if ui is not None else DesktopExercise(qmp, output)
    if mode == 'create':
        ui.operation('Create new vault', 'create')
        ui.operation('Verify vault passphrase', 'check', expected='Operation stopped', wrong=True)
        ui.operation('Verify vault passphrase', 'check')
        ui.operation('Create encrypted backup', 'backup')
        ui.operation('Verify backup', 'check-backup')
        ui.operation('Restore backup to empty target', 'restore', expected='Operation stopped')
    elif mode == 'restore':
        ui.operation('Restore backup to empty target', 'restore')
        ui.operation('Verify vault passphrase', 'check')
        ui.operation('Verify backup', 'check-backup')
    elif mode == 'setup':
        ui.button('Wallet'); ui.button('Prepare Hinkal enrollment', scroll=True)
        ui.find('Public enrollment request', timeout=150)
        ui.button('Review enrollment request'); ui.find('Review Hinkal enrollment', timeout=150)
        ui.qmp.picture(output, 'enrollment-review')
        ui.button('I approve this Hinkal enrollment', scroll=True)
        ui.secret('Vault passphrase', PASSWORD)
        ui.button('Enroll and save public account')
        ui.find('Verified public Hinkal account', timeout=150)
        ui.qmp.picture(output, 'enrollment-saved')
        ui.events.append({'action': 'enroll', 'screen': 'Verified public Hinkal account'})
        ui.button('Verify saved account'); ui.find('Public Hinkal account matches', timeout=150)
        ui.button('Back to Wallet'); ui.button('Prepare viewing export', scroll=True)
        ui.find('Review the privacy', timeout=150)
        ui.button('Review viewing request'); ui.find('Review online viewing access', timeout=150)
        ui.qmp.picture(output, 'viewing-disclosure')
        ui.button('I approve online viewing access', scroll=True)
        ui.secret('Offline wallet passphrase', PASSWORD)
        ui.secret('Separate viewing passphrase', VIEWING_PASSWORD)
        ui.secret('Repeat viewing passphrase', VIEWING_PASSWORD)
        ui.button('Encrypt and save viewing access', scroll=True)
        ui.find('Encrypted viewing access', timeout=150)
        ui.qmp.picture(output, 'viewing-saved')
        ui.events.append({'action': 'viewing-export', 'screen': 'Encrypted viewing access'})
        ui.button('Verify saved file'); ui.find('Encrypted viewing file matches', timeout=150)
    elif mode == 'pilot':
        ui.button('Wallet'); ui.button('Review $50 pilot setup', scroll=True)
        ui.find('Review $50 Hinkal pilot', timeout=150)
        ui.qmp.picture(output, 'pilot-review-top')
        ui.find_scrolling('Offline ISO SHA-256'); ui.find_scrolling('Companion SHA-256')
        ui.qmp.picture(output, 'pilot-artifact-bindings')
        ui.button('I approve this $50 pilot policy', scroll=True)
        ui.secret('Vault passphrase', PASSWORD)
        ui.button('Approve and export policy')
        ui.find('Pilot policy exported', timeout=150)
        ui.qmp.picture(output, 'pilot-exported')
        ui.events.append({'action': 'pilot-approval', 'screen': 'Pilot policy exported', 'transactionAuthorized': False})
    elif mode == 'requests':
        for section, kind, checks in [
            ('Payments', 'payment', ['Requested recipient amount: 50.0 USDC', 'Maximum total debit: 50.5 USDC', 'Maximum total fee: 0.5 USDC']),
            ('Swaps', 'swap', ['Maximum total debit: 0.001002 ETH', 'Maximum relay fee: 0.000002 ETH', 'Minimum received: 2.29 USDC', 'Minimum gross output: 2.307019 USDC'])]:
            ui.button(section); ui.button('Inspect USB request')
            ui.find('Review Hinkal request', timeout=150)
            ui.qmp.picture(output, kind + '-preview-top')
            for text in checks: ui.find_scrolling(text)
            ui.qmp.picture(output, kind + '-preview-amounts')
            ui.find_scrolling('Approval deadline')
            ui.find_scrolling('outside its approval window')
            ui.find_scrolling('Signing unavailable')
            ui.qmp.picture(output, kind + '-preview-blocked')
            ui.events.append({'action': kind + '-preview', 'amountsReadFromScreen': checks,
                              'expiredRequestDisclosed': True, 'signingUnavailable': True})
            ui.button('Cancel', scroll=True)
    elif mode in ('reject-requests', 'expired-requests'):
        for section, kind in [('Payments', 'payment'), ('Swaps', 'swap')]:
            ui.button(section); ui.button('Inspect USB request')
            ui.find('Operation stopped', timeout=150)
            ui.qmp.picture(output, kind + '-rejected')
            ui.events.append({'action': kind + '-rejection', 'screen': 'Operation stopped', 'noApprovalOffered': True})
            ui.button('Home')
    else: raise ValueError('Unknown vault exercise')
    (output / 'desktop-actions.json').write_text(json.dumps({'syntheticOnly': True, 'realDesktopInput': True,
        'noGuestCodeInjection': True, 'events': ui.events}, indent=2) + '\n')
    return ui.events

def extract(media, output, mode, seed=None):
    files = output / 'exchange-files'; files.mkdir()
    names = ['vault-multi-encrypted.json', 'vault-multi-backup.json', 'wallet-multi-public.json']
    self_transactions = ('owned-self-hinkal-transaction-sign', 'owned-self-hinkal-withdrawal-sign', 'owned-self-hinkal-swap-sign')
    self_proof = mode == 'owned-self-hinkal-proof-sign' or mode in self_transactions
    self_context = None
    if mode == 'pilot': names += ['hinkal-account.json', 'hinkal-pilot-request.json', 'hinkal-pilot-approval.json']
    if mode in ('setup', 'create-setup', 'recipient-export', 'create-setup-recipient'): names += ['hinkal-enrollment-request.json', 'hinkal-account.json', 'hinkal-viewing-request.json', 'hinkal-viewing-access.json']
    if mode in ('recipient-export', 'create-setup-recipient'): names += ['hinkal-recipient-request.json', 'hinkal-private-recipient-binding.json']
    if mode in ('requests', 'reject-requests', 'expired-requests'): names += ['hinkal-account.json', 'unsigned-hinkal-payment.json', 'unsigned-hinkal-swap.json']
    if mode == 'public-trade-sign': names += ['unsigned-trade-request.json', 'signed-trade-response.json']
    if mode == 'public-weth-sign': names += ['unsigned-weth-conversion.json', 'signed-weth-conversion.json']
    if mode == 'robinhood-transfer-sign': names += ['unsigned-robinhood-transfer.json', 'signed-robinhood-transfer.json']
    if mode == 'robinhood-transfer-refuse': names += ['unsigned-robinhood-transfer.json']
    if mode in ('hinkal-eth-deposit-sign', 'hinkal-usdc-deposit-sign'):
        asset = 'eth' if mode == 'hinkal-eth-deposit-sign' else 'usdc'
        names += ['hinkal-account.json', 'unsigned-hinkal-' + asset + '-deposit.json', 'signed-hinkal-' + asset + '-deposit.json']
    if self_proof:
        dedicated = mode in ('owned-self-hinkal-withdrawal-sign', 'owned-self-hinkal-swap-sign')
        stem = mode.removesuffix('-sign') if dedicated else 'owned-self-hinkal'
        request = stem if dedicated else stem + '-payment'
        names += ['hinkal-account.json', f'unsigned-{request}.json', f'{stem}-recovery.json',
                  f'signed-{request}.json', f'{stem}-local-proof.json', f'{stem}-offline-result.json', f'{stem}-offline-started.json']
        if mode in self_transactions:
            self_context = f'{stem}-transaction-context.json'
            names += [self_context, f'unsigned-{stem}-transaction.json', f'{stem}-transaction-started.json',
                      f'{stem}-transaction-result.json', f'signed-{stem}-transaction.json']
    for name in names:
        subprocess.run(['/usr/bin/mcopy', '-n', '-i', str(media), '::/DriveKey/' + name, str(files / name)], check=True, capture_output=True)
    vault = (files / 'vault-multi-encrypted.json').read_bytes()
    backup = (files / 'vault-multi-backup.json').read_bytes()
    if vault != backup: raise ValueError('Backup differs from preserved vault bytes')
    if mode == 'restore' and vault != Path(seed).read_bytes(): raise ValueError('Restored vault differs from original backup bytes')
    if mode == 'robinhood-transfer-refuse':
        listing = subprocess.check_output(['/usr/bin/mdir', '-i', str(media), '::/DriveKey'], text=True)
        if 'signed-robinhood-transfer.json' in listing.lower().split(): raise ValueError('A refused Robinhood request produced a signed file')
    if mode in ('public-trade-sign', 'public-weth-sign', 'robinhood-transfer-sign', 'robinhood-transfer-refuse', 'hinkal-eth-deposit-sign', 'hinkal-usdc-deposit-sign'):
        for name in names:
            if not name.startswith('signed-') and (files / name).read_bytes() != (Path(seed) / name).read_bytes():
                raise ValueError('Public signing changed a preserved input: ' + name)
    if self_proof:
        for name in names[:6]:
            if (files / name).read_bytes() != (Path(seed) / name).read_bytes():
                raise ValueError('Self proof signing changed a preserved input: ' + name)
        if self_context and (files / self_context).read_bytes() != (Path(seed) / self_context).read_bytes():
            raise ValueError('Self EVM signing changed the exact financial context')
    if mode in ('setup', 'pilot', 'requests', 'reject-requests', 'expired-requests', 'recipient-export') and vault != (Path(seed) / 'vault-multi-encrypted.json').read_bytes(): raise ValueError('Exercise changed the original vault')
    if mode == 'recipient-export':
        for name in names:
            if name not in ('hinkal-recipient-request.json', 'hinkal-private-recipient-binding.json') and (files / name).read_bytes() != (Path(seed) / name).read_bytes():
                raise ValueError('Receiving export changed a preserved input: ' + name)
    if mode == 'pilot':
        for name in names:
            if name != 'hinkal-pilot-approval.json' and (files / name).read_bytes() != (Path(seed) / name).read_bytes():
                raise ValueError('Pilot approval changed an existing input: ' + name)
    if mode in ('requests', 'reject-requests', 'expired-requests'):
        for name in names:
            if (files / name).read_bytes() != (Path(seed) / name).read_bytes(): raise ValueError('Request preview changed ' + name)
        listing = subprocess.check_output(['/usr/bin/mdir', '-i', str(media), '::/DriveKey'], text=True)
        if any(name in listing.lower().split() for name in ['signed-hinkal-payment.json', 'signed-hinkal-swap.json']): raise ValueError('Unexpected signature output')
    parsed = json.loads(vault); public = json.loads((files / 'wallet-multi-public.json').read_text())
    if parsed['kind'] != 'drivekey-multi-vault' or parsed['version'] != 3 or public != parsed['public']: raise ValueError('Unexpected published vault metadata')
    return {'encryptedVaultAndBackupMatch': True, 'publicIdentityMatches': True, 'restoreMatchesSeed': mode == 'restore',
            'ownedSelfProofInputsUnchanged': self_proof,
            'ownedSelfTransactionContextUnchanged': self_context is not None,
            'publicSigningInputsUnchanged': mode in ('public-trade-sign', 'public-weth-sign', 'hinkal-eth-deposit-sign', 'hinkal-usdc-deposit-sign'),
            'requestPreviewInputsUnchanged': mode in ('requests', 'reject-requests', 'expired-requests'), 'noSignatureCreated': mode in ('requests', 'reject-requests', 'expired-requests')}
