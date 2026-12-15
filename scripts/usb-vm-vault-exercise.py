"""Host-side input against the actual USB desktop. No guest code injection.

The glass desktop is driven the way a keyboard user drives it: Alt+number for the rail, Tab to a
control, Enter to press it, and typing into the focused field. The desktop prints one fixed-vocabulary
line per screen on the serial console (screen name and control order; never an amount, an address,
a file name or anything typed), which tells this bench where the focus is. Every step is still
recorded as a real screenshot, and the large headline text is read back from those pixels by OCR.
"""
import importlib.util
import json
import os
from pathlib import Path
import time
import re
import subprocess
from tempfile import TemporaryDirectory
from PIL import Image, ImageChops, ImageOps

SETUP_APPROVAL_LABEL = 'I approve the wallet setup and Hinkal identity signatures listed above.'


def content_ocr_image(original, *, setup_approval=False):
    """Prepare actual content pixels; setup-only crop excludes its checkbox.

    Sparse-text OCR omits the focused checkbox row. Its label begins at x305,
    so a block-text pass from x300 reads it without the x288 checkbox glyph.
    Whole-label equality still applies; no spending approval is shortened.
    """
    if original.size != (1280, 800):
        raise ValueError('Unexpected VM resolution for content OCR.')
    crop = original.crop((300 if setup_approval else 260, 90, 1260, 730))
    crop = ImageOps.invert(ImageOps.autocontrast(ImageOps.grayscale(crop)))
    return crop.resize((crop.width * 3, crop.height * 3))


def completion_observation(lines):
    completed = False
    for words in lines:
        tokens = re.findall(r'[a-z]+', ' '.join(word[0] for word in words).lower())
        pairs = list(zip(tokens, tokens[1:]))
        if ('operation', 'stopped') in pairs:
            return 'stopped'
        if ('completed', 'locally') in pairs:
            completed = True
    return 'completed' if completed else None


def approval_label_matches(observed, expected):
    def compact(value):
        value = re.sub(r'^\s*\|\s*(?=approve\b)', 'I ', value, flags=re.IGNORECASE)
        value = re.sub('[^a-z0-9]', '', value.lower())
        return 'i' + value[1:] if value.startswith('lapprove') else value
    return compact(observed) == compact(expected)


def approval_content_words(words):
    # Tesseract can combine a left navigation label and the action into one
    # line. Only the actual content pane can contain an approval button.
    content = [word for word in words if word[1] >= 260]
    if len(content) > 1:
        box, label = content[:2]
        # Actual Tk checkbox at x288 can be recognized as "1". Remove only
        # one isolated glyph in its fixed slot, with the label immediately to
        # its right on the same line. Never discard an arbitrary prefix word.
        if (box[0] in ('1', '0', 'O', '□', '☐', '☑', '✓') and
                278 <= box[1] <= 298 and 1 <= box[3] <= 16 and 1 <= box[4] <= 20 and
                300 <= label[1] <= 325 and label[1] >= box[1] + box[3] and
                abs(box[2] - label[2]) <= 4):
            content = content[1:]
    return content


def label_bounds(text, words):
    """Locate one complete label when OCR joins its adjacent words.

    This is only for navigation/field labels. Approval actions retain their
    stricter whole-line matching below; a longer approval is never truncated.
    """
    compact = lambda value: ''.join(char for char in value.lower() if char.isalnum())
    wanted = compact(text)
    for start in range(len(words)):
        selected, found = [], ''
        for word in words[start:]:
            selected.append(word); found += compact(word[0])
            if found == wanted:
                return (text, min(w[1] for w in selected), min(w[2] for w in selected),
                        max(w[1] + w[3] for w in selected), max(w[2] + w[4] for w in selected))
            if len(found) >= len(wanted) or not wanted.startswith(found):
                break
    return None


def glass_text_image(original, region, low=110, high=200, coloured=False):
    """Interface text of the glass desktop as dark on white, three times larger.

    Labels are drawn white or near white. Wallpaper, glass panels and coloured art are not, so the
    lowest colour channel separates text from everything behind it. The picture is enlarged first and
    ramped after (110..200), which keeps the thin strokes of the small Details text readable.
    """
    if original.size != (1280, 800):
        raise ValueError('Unexpected VM resolution for glass OCR.')
    red, green, blue = original.convert('RGB').crop(region).split()
    # Warnings and banners are amber: their blue channel is low, so they are read from the brightest channel instead.
    lowest = (ImageChops.lighter if coloured else ImageChops.darker)((ImageChops.lighter if coloured else ImageChops.darker)(red, green), blue)
    large = lowest.resize((lowest.width * 3, lowest.height * 3), Image.LANCZOS)
    # A label on a lit control (focused button, active rail item) sits on a lighter panel: read it with a higher ramp.
    return large.point(lambda value: 255 - max(0, min(255, round((value - low) * 255 / (high - low)))))


def helper():
    spec = importlib.util.spec_from_file_location('hinkal_ui_primitives', Path(__file__).with_name('hinkal-vm-vault-exercise.py'))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module); return module


def last_trace(serial):
    """Newest complete desktop trace line in the serial log, or None."""
    for line in reversed(serial.splitlines()):
        at = line.find('DRIVEKEY_UI {')
        if at < 0: continue
        try: value = json.loads(line[at + len('DRIVEKEY_UI '):])
        except ValueError: continue
        if (isinstance(value, dict) and isinstance(value.get('order'), list) and all(isinstance(n, str) for n in value['order'])
                and type(value.get('focus')) is int and isinstance(value.get('mode'), str) and type(value.get('busy')) is bool
                and type(value.get('screen')) is int and type(value.get('ready')) is bool):
            return value
    return None


SCREEN = (0, 0, 1280, 800)
CONTENT = (96, 52, 1280, 764)       # right of the icon rail, below the flat top strip, above the status line
SECTIONS = {'Home': 1, 'Requests': 2, 'Wallet': 3, 'Back up': 4}
SELF_TRANSACTIONS = ('owned-self-hinkal-transaction-sign', 'owned-self-hinkal-withdrawal-sign', 'owned-self-hinkal-swap-sign')


def exercise(qmp, output, mode, password, viewing_password=None, *, self_export_only=False):
    if self_export_only and mode not in SELF_TRANSACTIONS:
        raise ValueError('Early return requires the Self transaction signing exercise')
    base = helper(); base.PASSWORD = password
    if mode in ('vault-create-setup', 'fork-wallet-setup', 'vault-setup', 'guided-setup'):
        if viewing_password is None or viewing_password == password:
            raise ValueError('Separate disposable viewing secret required')
        base.VIEWING_PASSWORD = viewing_password

    class Desktop(base.DesktopExercise):
        """Keys in, real screenshots out, for the glass desktop."""
        def state(self):
            try: return last_trace((self.output / 'serial.log').read_text(errors='replace'))
            except OSError: return None
        def wait(self, accept, what, timeout=150):
            start = time.monotonic()
            while time.monotonic() - start < timeout:
                state = self.state()
                if state is not None and accept(state): return state
                time.sleep(.25)
            raise RuntimeError('Desktop did not reach: ' + what + ' / last ' + json.dumps(self.state()))
        def idle(self, timeout=150):
            # 'ready' is set by the desktop only after the current screen has been laid out and drawn.
            return self.wait(lambda s: s['ready'] and not s['busy'], 'idle', timeout)
        def screen(self, mode_name, timeout=150, has=None):
            """Wait until this screen is up and settled; `has` names a control it must offer."""
            return self.wait(lambda s: s['mode'] == mode_name and s['ready'] and not s['busy'] and (has is None or has in s['order']),
                             mode_name + (' with ' + has if has else ''), timeout)
        def key(self, value, pause=.2):
            self.qmp.key(value); time.sleep(pause)
        # A tick's sentence is read without its first word: OCR joins the leading "I" with the box drawn beside it.
        # The rest must be the end of its line, with at most the box and that "I" before it.
        VISIBLE = {'Approve setup (tick)': 'approve the wallet setup and Hinkal identity signatures listed above.',
                   'Viewing access (tick)': 'Create encrypted viewing access for the online dapp',
                   'Approve viewing (tick)': 'understand the viewing disclosure and approve this encrypted export.'}
        RAIL = (0, 52, 96, 800)
        RAMPS = ((110, 200), (130, 215), (150, 230), (90, 180))
        def matches(self, text, area, ramp, *, whole_line=False, tail=False, anchored=False):
            """Every place where this label is read on the real screen, as (x0, y0, x1, y1) screen pixels.
            whole_line: the label is the entire line (approvals). anchored: it starts the line (a row's own
            label, so "Network" is not satisfied by "Maximum network fee"). tail: it ends the line."""
            compact = lambda value: ''.join(char for char in value.lower() if char.isalnum())
            box = lambda words: (min(w[1] for w in words), min(w[2] for w in words), max(w[1] + w[3] for w in words), max(w[2] + w[4] for w in words))
            wanted, found = compact(text), []
            try:
                for page_mode in (11, 6):
                    for words in self.read(area, page_mode, ramp):
                        if whole_line:
                            if approval_label_matches(' '.join(word[0] for word in words), text): found.append(box(words))
                            continue
                        for first in range(1 if anchored else len(words)):
                            run = ''
                            for last in range(first, len(words)):
                                run += compact(words[last][0])
                                if not wanted.startswith(run): break
                                if run == wanted:
                                    if not tail or (last == len(words) - 1 and first <= 2): found.append(box(words[first:last + 1]))
                                    break
                    if found: break
            except (OSError, subprocess.SubprocessError):
                pass
            return found
        def locate(self, name):
            """Where to click for this control: the centre of its own label as read from the real screen.
            A row is named "Title / Action": the title is found first, then the action label beside it.
            A label that also heads the screen is taken at its lowest place, which is the button."""
            title, action = name.rsplit(' / ', 1) if ' / ' in name else (name, '')     # the title itself may hold a slash
            text = self.VISIBLE.get(name, title)
            rail = name in SECTIONS or name == 'Shut down'
            approve = name.lower().startswith('i approve')
            centre = lambda spot: ((spot[0] + spot[2]) / 2, (spot[1] + spot[3]) / 2)
            for attempt in range(2):
                heading = None
                for ramp in self.RAMPS:
                    for area in ((self.RAIL,) if rail else (CONTENT, SCREEN)):
                        spots = self.matches(text, area, ramp, whole_line=approve, tail=name in self.VISIBLE)
                        if not rail: spots = [spot for spot in spots if spot[0] >= CONTENT[0]]
                        if not spots: continue
                        spot = max(spots, key=lambda value: value[1])
                        if not rail and not action and spot[3] < 100:
                            # Only the screen's own heading was read (it can carry the same words as its button).
                            # A lit button needs another reading: keep looking before settling for this place.
                            heading = heading or spot; continue
                        if not action: return centre(spot)
                        # A row: every place the title was read is tried, leftmost first (the action can carry
                        # the same word as the title), and the action label must sit to its right on that row.
                        for spot in sorted(spots, key=lambda value: value[0]):
                            row = centre(spot)[1]
                            for other in self.RAMPS:
                                beside = [value for value in self.matches(action, area, other)
                                          if value[0] > spot[2] and abs(centre(value)[1] - row) <= 26]
                                if beside: return centre(min(beside, key=lambda value: abs(centre(value)[1] - row)))
                if heading is not None and attempt: return centre(heading)
                time.sleep(.6)
            raise RuntimeError('Control not read from the screen: ' + name)
        def park(self):
            """Move the pointer to the empty bottom-right corner (motion only), so it never covers a label."""
            self.qmp.command('input-send-event', {'events': [
                {'type': 'abs', 'data': {'axis': 'x', 'value': round(1274 * 32767 / 1280)}},
                {'type': 'abs', 'data': {'axis': 'y', 'value': round(794 * 32767 / 800)}}]})
            time.sleep(.25)
        def press(self, name, timeout=20):
            """Press a control the way a person does: find its label on the real screen and click there.
            The desktop's serial line is used only to bring the control into view (Tab scrolls to it) and to
            know that the screen has settled; what is pressed, and where, comes from the pixels."""
            state = self.idle(timeout)
            if name not in state['order']: state = self.wait(lambda s: name in s['order'] and s['ready'] and not s['busy'], 'control ' + name, timeout)
            if name not in SECTIONS and name != 'Shut down':
                target = state['order'].index(name)
                for _ in range(len(state['order']) + 2):
                    state = self.state()
                    if state['focus'] == target and state['order'][target] == name: break
                    self.key('tab', .3)
                else: raise RuntimeError('Keyboard focus did not reach: ' + name)
            x, y = self.locate(name)
            self.events.append({'pressed': name, 'screenMode': state['mode'], 'clickedAt': [round(x), round(y)]})
            self.click(x, y)
            self.park()
        def reach(self, name, mode_name, timeout=150, has=None):
            """Press the named control, then wait for the screen it must lead to: a newer screen than the one
            the control was on (two steps of a legacy tool can share one mode name), settled, in the expected
            mode. A stopped or error screen ends the run at once; it is never waited out or retried."""
            before = self.idle()['screen']
            self.press(name)
            start = time.monotonic()
            while time.monotonic() - start < timeout:
                state = self.state()
                if state is not None and state['screen'] > before and state['ready'] and not state['busy']:
                    if state['mode'] == mode_name and (has is None or has in state['order']): return state
                    if state['mode'] == 'result' or state['mode'].endswith('-error'):
                        raise RuntimeError('Desktop stopped at ' + state['mode'] + ' instead of ' + mode_name + ' after: ' + name)
                time.sleep(.25)
            raise RuntimeError('Desktop did not reach: ' + mode_name + ' after ' + name + ' / last ' + json.dumps(self.state()))
        def section(self, label):
            before = self.idle()['screen']
            self.press(label)                    # the rail label, read from the screen and clicked
            self.wait(lambda s: s['screen'] > before and s['mode'] == 'section' and s['ready'] and not s['busy'], 'section ' + label)
        def type_secret(self, value, nth=0):
            """Type into the screen's nth password field (0 is the first)."""
            state = self.wait(lambda s: not s['busy'] and s['order'].count('<field>') > nth, 'password field %d' % nth, 150)
            target = [index for index, name in enumerate(state['order']) if name == '<field>'][nth]
            for _ in range(len(state['order']) + 2):
                if self.state()['focus'] == target: break
                self.key('tab', .3)
            else: raise RuntimeError('Keyboard focus did not reach the password field')
            self.key('ctrl-a', .15)
            for char in value:
                if char not in '0123456789abcdefx': raise ValueError('Unexpected synthetic input')
                self.qmp.key(char); time.sleep(.1)
        def read(self, region=CONTENT, page_mode=11, ramp=(110, 200)):
            self.qmp.picture(self.output, 'current-screen')
            with TemporaryDirectory(prefix='drivekey-glass-ocr-') as scratch:
                path = Path(scratch) / 'text.png'
                with Image.open(self.output / 'current-screen.png') as original:
                    glass_text_image(original, region, *ramp).save(path)
                return self.ocr(path, page_mode, region[0], region[1], 3)
        def seen(self, text, region=CONTENT, ramp=(110, 200)):
            try:
                for page_mode in (11, 6):
                    for words in self.read(region, page_mode, ramp):
                        for start in range(len(words)):
                            bounds = label_bounds(text, words[start:])
                            if bounds: return bounds
            except (OSError, subprocess.SubprocessError):
                pass
            return None
        def headline(self, text, timeout=60):
            """The large text of the screen, read back from the real pixels."""
            start = time.monotonic()
            while time.monotonic() - start < timeout:
                if self.seen(text): return True
                time.sleep(.5)
            raise RuntimeError('Headline not read from the screen: ' + text)
        def read_details(self, labels, either=()):
            """Scroll the open Details, saving a screenshot at every step, until every required label has
            been read back from the real pixels. A label that is never read stops the run."""
            found = []
            for step in range(14):
                self.qmp.picture(self.output, 'details-%02d' % step)
                for label in (*labels, *either):
                    if label not in found and self.seen(label): found.append(label)
                if all(label in found for label in labels) and (not either or any(label in found for label in either)): break
                self.key('down', .12); self.key('down', .12); self.key('down', .12)
            missing = [label for label in labels if label not in found]
            if either and not any(label in found for label in either): missing.append(' or '.join(either))
            if missing: raise RuntimeError('Review terms not read from the screen: ' + ', '.join(missing))
            for _ in range(10): self.key('pgup', .08)
            time.sleep(.4)
            return found
        def completed(self, timeout=240):
            self.screen('result', timeout)
            start = time.monotonic()
            while time.monotonic() - start < 60:
                try: state = completion_observation(self.read(CONTENT, 11))
                except (OSError, subprocess.SubprocessError): state = None
                if state == 'stopped':
                    raise RuntimeError('Actual offline operation stopped; preserve all media. No retry was made.')
                if state == 'completed': return
                time.sleep(1)
            raise RuntimeError('Desktop completion not read from the screen.')
        def stopped(self, timeout=240):
            """The result screen must say that the operation stopped (used for the wrong-password check)."""
            self.screen('result', timeout)
            start = time.monotonic()
            while time.monotonic() - start < 60:
                try: state = completion_observation(self.read(CONTENT, 11))
                except (OSError, subprocess.SubprocessError): state = None
                if state == 'completed':
                    raise RuntimeError('A wrong password was accepted; preserve all media.')
                if state == 'stopped': return
                time.sleep(1)
            raise RuntimeError('Stopped operation not read from the screen.')
        def open_details(self):
            if 'Hide details' not in self.idle()['order']:
                self.press('Details')
                self.wait(lambda s: 'Hide details' in s['order'] and not s['busy'], 'open Details')
        def at_line_start(self, label):
            # White labels first; then the brightest-channel reading, which also sees amber banners and warnings.
            return any(self.matches(label, CONTENT, ramp, anchored=True) for ramp in (*self.RAMPS[:2], (150, 230, True), (170, 245, True)))
        def require(self, labels, what, either=()):
            """Every label, and one of `either`, must be read back from the real pixels of the current screen,
            each as the start of its own line."""
            missing = [label for label in labels if not self.at_line_start(label)]
            if either and not any(self.at_line_start(label) for label in either): missing.append(' or '.join(either))
            if missing: raise RuntimeError(what + ' not read from the screen: ' + ', '.join(missing))
        def unlock_and_sign(self, approved_mode, name, timeout):
            self.screen(approved_mode, 150, has='Sign')
            self.require(['Approved fingerprint'], 'Unlock screen')
            self.type_secret(password)
            self.qmp.picture(self.output, name + '-approved-fingerprint')
            self.press('Sign')
            self.completed(timeout=timeout)
        def home(self):
            self.press('Home'); self.wait(lambda s: s['mode'] == 'section' and not s['busy'], 'Home')
        def requests(self):
            self.section('Requests')
            self.press('Refresh')
            time.sleep(1); self.wait(lambda s: s['mode'] == 'section' and not s['busy'], 'refreshed requests')

    ui = Desktop(qmp, output)
    ui.wait(lambda s: s['mode'] == 'section' and s['ready'] and not s['busy'], 'first Home screen', 240)

    def reject_wrong_password():
        """The backup check must refuse a password that differs by one character."""
        ui.section('Back up')
        ui.press('Check backup / Check')
        ui.screen('vault-check-backup', has='Check backup')
        ui.type_secret(password + 'x')
        ui.press('Check backup')
        ui.stopped(timeout=150)
        qmp.picture(output, 'result-check-backup-wrong')
        ui.events.append({'action': 'check-backup', 'wrongPassword': True, 'screen': 'Operation stopped'})
        ui.home()

    def verify_backup():
        """Use the real backup screen before any Self authorization."""
        ui.section('Back up')
        ui.press('Check backup / Check')
        ui.screen('vault-check-backup', has='Check backup')
        ui.type_secret(password)
        ui.press('Check backup')
        ui.completed(timeout=150)
        qmp.picture(output, 'result-check-backup')
        ui.events.append({'action': 'check-backup', 'wrongPassword': False, 'screen': 'Completed locally'})
        ui.home()

    def vault_tool(label, action, *, wrong=False, expected='Completed locally'):
        """One tool of the Advanced vault page, through the real screens: open it, type, run it, read the result."""
        ui.section('Back up')
        ui.press('Advanced / Advanced')
        ui.wait(lambda s: (label + ' / Open') in s['order'] and s['ready'] and not s['busy'], 'vault tools')
        ui.press(label + ' / Open')
        ui.screen('vault-' + action)
        ui.type_secret(password + ('x' if wrong else ''))
        if action == 'create': ui.type_secret(password, 1)
        ui.press({'create': 'Create vault', 'check': 'Check password', 'backup': 'Make backup',
                  'check-backup': 'Check backup', 'restore': 'Restore backup'}[action])
        (ui.completed if expected == 'Completed locally' else ui.stopped)(timeout=240)
        qmp.picture(output, 'result-' + action + ('-wrong' if wrong else ''))
        ui.events.append({'action': action, 'wrongPassword': wrong, 'screen': expected})
        ui.home()

    def advanced_tools(control):
        """The legacy tools page (Back up, then Advanced), up and offering this control."""
        ui.section('Back up')
        ui.press('Advanced / Advanced')
        ui.wait(lambda s: control in s['order'] and s['ready'] and not s['busy'], 'vault tools with ' + control)

    def legacy_setup():
        """Separate Hinkal enrollment, then the separately encrypted viewing export, through the Advanced
        tools. Every button is pressed by its name after its label was read from the screen; every heading
        and outcome the original exercise located by OCR is read back from the pixels here too."""
        advanced_tools('Prepare Hinkal enrollment')
        ui.reach('Prepare Hinkal enrollment', 'hinkal-enrollment-result', has='Review enrollment request')
        ui.headline('Public enrollment request')
        ui.reach('Review enrollment request', 'hinkal-enrollment-review', has='I approve this Hinkal enrollment')
        ui.headline('Review Hinkal enrollment')
        qmp.picture(output, 'enrollment-review')
        ui.reach('I approve this Hinkal enrollment', 'hinkal-enrollment-form', has='Enroll and save public account')
        ui.require(['Vault passphrase'], 'Enrollment unlock form')
        ui.type_secret(password)
        ui.reach('Enroll and save public account', 'hinkal-enrollment-result', has='Verify saved account')
        ui.headline('Verified public Hinkal account')
        qmp.picture(output, 'enrollment-saved')
        ui.events.append({'action': 'enroll', 'screen': 'Verified public Hinkal account'})
        ui.reach('Verify saved account', 'hinkal-enrollment-result', has='Back to Wallet')
        ui.headline('Public Hinkal account matches')
        qmp.picture(output, 'enrollment-verified')
        ui.reach('Back to Wallet', 'section')
        advanced_tools('Prepare viewing export')
        ui.reach('Prepare viewing export', 'hinkal-viewing-result', has='Review viewing request')
        ui.headline('Review the privacy')
        ui.reach('Review viewing request', 'hinkal-viewing-review', has='I approve online viewing access')
        ui.headline('Review online viewing access')
        qmp.picture(output, 'viewing-disclosure')
        ui.reach('I approve online viewing access', 'hinkal-viewing-form', has='Encrypt and save viewing access')
        ui.require(['Offline wallet passphrase', 'Separate viewing passphrase', 'Repeat viewing passphrase'], 'Viewing export form')
        ui.type_secret(password)
        ui.type_secret(viewing_password, 1)
        ui.type_secret(viewing_password, 2)
        ui.reach('Encrypt and save viewing access', 'hinkal-viewing-result', has='Verify saved file')
        ui.headline('Encrypted viewing access')
        qmp.picture(output, 'viewing-saved')
        ui.events.append({'action': 'viewing-export', 'screen': 'Encrypted viewing access'})
        ui.reach('Verify saved file', 'hinkal-viewing-result', has='Back to Wallet')
        ui.headline('Encrypted viewing file matches')
        qmp.picture(output, 'viewing-verified')
        (output / 'desktop-actions.json').write_text(json.dumps({'syntheticOnly': True, 'realDesktopInput': True,
            'noGuestCodeInjection': True, 'events': ui.events}, indent=2) + '\n')

    def recipient_export():
        """The receiving (recipient) export of an enrolled wallet, after its backup was verified."""
        vault_tool('Verify backup', 'check-backup')
        advanced_tools('Prepare receiving export')
        ui.reach('Prepare receiving export', 'hinkal-recipient-result', has='Review receiving request')
        ui.headline('Receiving request prepared')
        ui.reach('Review receiving request', 'hinkal-recipient-review', has='I approve this receiving export')
        ui.headline('Review private receiving details')
        qmp.picture(output, 'receiving-review')
        ui.reach('I approve this receiving export', 'hinkal-recipient-form', has='Sign and save receiving details')
        ui.require(['Vault passphrase'], 'Receiving unlock form')
        ui.type_secret(password)
        ui.reach('Sign and save receiving details', 'hinkal-recipient-result', has='Verify saved receiving file')
        ui.headline('Private receiving details saved')
        qmp.picture(output, 'receiving-saved')
        ui.reach('Verify saved receiving file', 'hinkal-recipient-result', has='Back to Wallet')
        ui.headline('Private receiving details match')
        qmp.picture(output, 'receiving-verified')
        ui.events.append({'action': 'recipient-export', 'screen': 'Private receiving details match', 'nonfinancial': True})

    if mode in ('vault-create', 'vault-create-setup', 'fork-wallet-setup'):
        vault_tool('Create new vault', 'create')
        vault_tool('Verify vault passphrase', 'check', wrong=True, expected='Operation stopped')
        vault_tool('Verify vault passphrase', 'check')
        vault_tool('Create encrypted backup', 'backup')
        vault_tool('Verify backup', 'check-backup')
        vault_tool('Restore backup to empty target', 'restore', expected='Operation stopped')
        if mode in ('vault-create-setup', 'fork-wallet-setup'): legacy_setup()
        if mode == 'fork-wallet-setup': recipient_export()
        if mode == 'vault-create':
            # Shut down with the mouse, on the real button, and wait for the guest's own report of it. The
            # boot runner sends its keyboard shortcut only when the guest has not reported a shutdown, so
            # this run passes only if the button itself shut the desktop down cleanly.
            x, y = ui.locate('Shut down')
            ui.click(x, y)                       # no pointer parking afterwards: the guest is going away
            start, report = time.monotonic(), None
            while report is None and time.monotonic() - start < 90:
                try: lines = [line for line in (output / 'serial.log').read_text(errors='replace').splitlines() if 'DRIVEKEY_INTERACTIVE_SHUTDOWN' in line]
                except OSError: lines = []
                if lines: report = lines[-1]
                else: time.sleep(.5)
            if report is None: raise RuntimeError('The Shut down button did not shut the desktop down.')
            if '"shutdownPassed": true' not in report: raise RuntimeError('The Shut down button did not end in a clean shutdown.')
            ui.events.append({'action': 'shutdown-by-button', 'input': 'mouse', 'guestReportedCleanShutdown': True})
        return ui.events
    if mode == 'vault-setup':
        legacy_setup()
        return ui.events
    if mode == 'recipient-export':
        recipient_export()
        return ui.events
    if mode == 'guided-setup':
        # Actual QMP keyboard only. No guest code injection, fixture-policy substitution or
        # externally generated wallet.
        qmp.picture(output, 'home-before-setup')
        ui.press('Set up wallet')
        ui.screen('setup-form', has='Create wallet')
        ui.headline('Create a password')
        ui.type_secret(password)
        ui.type_secret(password, 1)              # repeat
        # Without the consent tick the button must not start anything.
        ui.press('Create wallet')
        time.sleep(2)
        state = ui.idle()
        if state['mode'] != 'setup-form': raise RuntimeError('Setup started without the consent tick')
        qmp.picture(output, 'guided-create-blocked-without-consent')
        ui.press('Approve setup (tick)')
        ui.press('Viewing access (tick)')        # explicit optional viewing export
        ui.wait(lambda s: 'Approve viewing (tick)' in s['order'] and s['order'].count('<field>') == 4, 'viewing fields')
        ui.type_secret(viewing_password, 2)
        ui.type_secret(viewing_password, 3)
        ui.press('Approve viewing (tick)')       # viewing disclosure
        qmp.picture(output, 'guided-create-before-submit')
        ui.press('Create wallet')                # exactly once with every approval set
        ui.screen('setup-result', 900)
        ui.headline('Wallet ready')
        qmp.picture(output, 'guided-setup-verified')
        ui.events.append({'action': 'guided-setup', 'screen': 'Wallet ready', 'actualDesktopInput': True,
                          'distinctViewingPassword': True, 'explicitIdentityConsent': True,
                          'explicitViewingConsent': True, 'blockedWithoutConsent': True,
                          'networkSubmission': False, 'mainnetAuthority': False})
        ui.press('Done')
        time.sleep(1); ui.wait(lambda s: s['mode'] == 'section' and not s['busy'], 'Home after setup')
        qmp.picture(output, 'home-after-setup')
        reject_wrong_password()
        verify_backup()
        ui.section('Back up')
        ui.press('Restore or continue setup / Restore')
        ui.screen('setup-choice', has='Continue setup')
        ui.press('Continue setup')
        ui.screen('setup-form', has='Continue')
        ui.type_secret(password)
        ui.press('Approve setup (tick)')
        ui.press('Continue')
        ui.screen('setup-result', 900)
        ui.headline('Wallet ready')
        qmp.picture(output, 'guided-resume-verified')
        ui.events.append({'action': 'guided-resume', 'screen': 'Wallet ready',
                          'newWalletRequested': False, 'networkSubmission': False})
        return ui.events
    # R101 tester pack. DRIVEKEY_RH_REFUSAL names what the stick must show for a refused request: the heading of one
    # fixed reason.
    # DRIVEKEY_VM_SCREENS (another display size) drives the same screens by keyboard and only takes pictures: the text
    # reading below is tuned to 1280x800 and is not used there.
    expected_refusal = os.environ.get('DRIVEKEY_RH_REFUSAL', '')
    other_size = os.environ.get('DRIVEKEY_VM_SCREENS', '')
    def keyboard_press(name, timeout=60):
        state = ui.wait(lambda s: name in s['order'] and s['ready'] and not s['busy'], 'control ' + name, timeout)
        target = state['order'].index(name)
        for _ in range(len(state['order']) + 2):
            state = ui.state()
            if state['focus'] == target and state['order'][target] == name: break
            ui.key('tab', .3)
        else: raise RuntimeError('Keyboard focus did not reach: ' + name)
        ui.events.append({'pressedByKeyboard': name, 'screenMode': state['mode']})
        ui.key('ret', .5)
    def sized_picture(name):
        qmp.picture(output, name)
        with Image.open(output / (name + '.png')) as shot: ui.events.append({'picture': name, 'size': list(shot.size)})
    if other_size and mode in ('robinhood-transfer-sign', 'robinhood-transfer-refuse'):
        sized_picture('home-with-request')
        before = ui.idle()['screen']; keyboard_press('Requests')
        ui.wait(lambda s: s['screen'] > before and s['mode'] == 'section' and s['ready'] and not s['busy'], 'section Requests')
        keyboard_press('Refresh'); time.sleep(1); ui.wait(lambda s: s['mode'] == 'section' and not s['busy'], 'refreshed requests')
        sized_picture('requests')
        keyboard_press('Robinhood Chain payment / Review')
        if mode == 'robinhood-transfer-refuse':
            ui.screen('result', 120); time.sleep(1); sized_picture('robinhood-refused')
            ui.events.append({'action': mode, 'displaySize': other_size, 'textReadBack': False, 'offlineTransactionSigning': False, 'networkSubmission': False})
            return ui.events
        ui.screen('robinhood-transfer-review', has='Details'); time.sleep(1); sized_picture('robinhood-review')
        keyboard_press('Details'); ui.wait(lambda s: 'Hide details' in s['order'] and not s['busy'], 'open Details'); time.sleep(.6)
        sized_picture('robinhood-details')
        keyboard_press('I approve these exact terms')
        ui.screen('robinhood-transfer-approved', 150, has='Sign')
        ui.type_secret(password); time.sleep(.5); sized_picture('robinhood-passphrase')
        keyboard_press('Sign')
        ui.screen('result', 200); time.sleep(1); sized_picture('robinhood-signed')
        ui.events.append({'action': mode, 'displaySize': other_size, 'textReadBack': False, 'offlineTransactionSigning': True, 'networkSubmission': False})
        return ui.events
    if mode == 'robinhood-transfer-refuse':
        # A request the signer must refuse: opened from the real inbox, it must stop and name the expected reason.
        qmp.picture(output, 'home-with-request')
        ui.requests()
        qmp.picture(output, 'requests')
        ui.press('Robinhood Chain payment / Review')
        ui.stopped(120)
        if expected_refusal: ui.headline(expected_refusal)            # the fixed reason, read back from the real pixels
        qmp.picture(output, 'robinhood-refused')
        ui.events.append({'action': mode, 'screen': 'Operation stopped', 'reasonReadFromScreen': expected_refusal or None, 'offlineTransactionSigning': False, 'networkSubmission': False})
        return ui.events
    if mode in ('public-trade-sign', 'public-weth-sign', 'robinhood-transfer-sign', 'hinkal-eth-deposit-sign', 'hinkal-usdc-deposit-sign'):
        # One exact request is seeded by the boot runner. Open it from the real inbox.
        # The signing broker verifies the encrypted backup before and after its key worker.
        scope = {'public-trade-sign': 'trade', 'public-weth-sign': 'weth-conversion', 'robinhood-transfer-sign': 'robinhood-transfer',
                 'hinkal-eth-deposit-sign': 'hinkal-eth-deposit', 'hinkal-usdc-deposit-sign': 'hinkal-usdc-deposit'}[mode]
        row = {'trade': 'Payment or swap', 'weth-conversion': 'ETH / WETH conversion', 'robinhood-transfer': 'Robinhood Chain payment',
               'hinkal-eth-deposit': 'Private ETH deposit', 'hinkal-usdc-deposit': 'Private USDC deposit'}[scope]
        qmp.picture(output, 'home-with-request')
        ui.requests()
        qmp.picture(output, 'requests')
        ui.press(row + ' / Review')
        state = ui.screen(scope + '-review', has='I approve these exact terms')
        ui.headline('Private deposit' if scope.startswith('hinkal-') else 'Review')      # which screen this is, from the pixels
        qmp.picture(output, 'public-ethereum-review')
        if scope == 'robinhood-transfer' and not ui.seen('Robinhood Chain'): raise RuntimeError('Robinhood Chain not read from the review card')
        # The key terms are on the card itself, before Details is opened.
        # A payment or swap names its recipient; an approval names the spender it authorizes instead.
        if scope.startswith('hinkal-'): ui.require(['Network', 'Deadline'], 'Key terms')
        else: ui.require(['Network', 'Maximum network fee'], 'Key terms', either=('Recipient', 'Approved spender'))
        ui.open_details()
        if scope.startswith('hinkal-'): read = ui.read_details(['depositAmount', 'network', 'expiresAt'])
        else: read = ui.read_details(['Amount', 'Sender', 'Network', 'Nonce', 'Gas limit', 'Fingerprint'], either=('Recipient', 'Approved spender'))
        qmp.picture(output, 'public-ethereum-review-top')
        ui.press('I approve these exact terms')
        ui.unlock_and_sign(scope + '-approved', 'public-ethereum', 150)
        qmp.picture(output, 'public-ethereum-signed-export')
        ui.events.append({'action': mode, 'screen': 'Completed locally', 'offlineTransactionSigning': True,
                          'detailsOpenedBeforeApproval': True, 'detailsLabelsReadByOcr': read,
                          'networkSubmission': False, 'backupVerifiedBeforeSigning': True})
    elif mode == 'owned-self-hinkal-proof-sign' or mode in SELF_TRANSACTIONS:
        withdrawal = mode == 'owned-self-hinkal-withdrawal-sign'
        swap = mode == 'owned-self-hinkal-swap-sign'
        operation = 'swap' if swap else 'withdrawal' if withdrawal else 'payment'
        proof_scope = 'owned-self-hinkal-' + operation
        gas_scope = 'owned-self-hinkal-' + ('' if operation == 'payment' else operation + '-') + 'transaction'
        row, gas_row = 'Test ' + operation + ' / Review exact terms', 'Test gas step (' + operation + ') / Review exact terms'
        verify_backup()
        ui.requests()
        ui.press(row)
        ui.screen(proof_scope + '-review', has='I approve these exact terms')
        ui.headline('Review unfunded Self ' + operation)
        ui.require(['Local fork test only'], 'Test banner')
        qmp.picture(output, 'owned-self-review')
        ui.require(['Approval deadline'], 'Key terms')
        ui.open_details()
        labels = ['Selected-input ceiling (base units)', 'Approval deadline'] + (['Minimum output', 'route hash'] if swap else [])
        read = ui.read_details(labels)
        qmp.picture(output, 'owned-self-bounded-review')
        ui.press('I approve these exact terms')
        ui.unlock_and_sign(proof_scope + '-approved', 'owned-self', 480)
        qmp.picture(output, 'owned-self-proof-export')
        ui.events.append({'action': mode, 'screen': 'Completed locally', 'offlineProtocolAuthorizationAndProof': True,
                          'offlineTransactionSigning': False, 'networkSubmission': False, 'detailsLabelsReadByOcr': read,
                          'backupVerifiedBeforeSigning': True, 'mainnetAuthority': False})
        if mode in SELF_TRANSACTIONS:
            # The explicit second approval happens before historical recovery;
            # neither stage renews the original ten-minute intent.
            ui.home(); ui.requests()
            ui.press(gas_row)
            ui.screen(gas_scope + '-review', has='I approve this exact transaction')
            ui.headline('Review exact unfunded Self transaction')
            ui.require(['Second approval'], 'Test banner')
            qmp.picture(output, 'owned-self-evm-review')
            ui.require(['Maximum network debit', 'Original approval deadline'], 'Key terms')
            ui.open_details()
            read = ui.read_details(['Full selected gross input (base units)', 'Maximum network debit', 'Original approval deadline'])
            qmp.picture(output, 'owned-self-evm-bounded-review')
            ui.press('I approve this exact transaction')
            ui.unlock_and_sign(gas_scope + '-approved', 'owned-self-evm', 480)
            qmp.picture(output, 'owned-self-evm-export')
            ui.events.append({'action': mode, 'screen': 'Completed locally', 'detailsLabelsReadByOcr': read,
                              'offlineTransactionSigning': True, 'networkSubmission': False,
                              'backupVerifiedBeforeSigning': True, 'mainnetAuthority': False})
            # The caller still shuts down cleanly and extracts every retained file.
            # Run the two historical recovery exercises after local settlement.
            if self_export_only:
                return ui.events
            ui.home(); ui.requests()
            ui.press(gas_row)
            ui.screen(gas_scope + '-review', has='Verify and finish transaction export')
            ui.press('Verify and finish transaction export')
            ui.completed(timeout=480)
            qmp.picture(output, 'owned-self-evm-retained-recovery')
            ui.events.append({'action': 'owned-self-evm-retained-recovery', 'screen': 'Completed locally',
                              'networkSubmission': False, 'newSigningRequested': False})
        ui.home(); ui.requests()
        ui.press(row)
        ui.screen(proof_scope + '-review', has='Verify and finish exports')
        ui.press('Verify and finish exports')
        ui.completed(timeout=480)
        qmp.picture(output, 'owned-self-retained-proof-recovery')
        ui.events.append({'action': 'owned-self-retained-proof-recovery', 'screen': 'Completed locally',
                          'networkSubmission': False, 'newSigningRequested': False})
    elif mode == 'vault-restore':
        ui.section('Back up')
        ui.press('Restore or continue setup / Restore')
        ui.screen('setup-choice', has='Restore from backup')
        ui.press('Restore from backup')
        ui.screen('setup-form', has='Restore wallet')
        ui.type_secret(password)
        ui.press('Approve setup (tick)')
        ui.press('Restore wallet')               # optional viewing export left unticked
        ui.screen('setup-result', 900)
        ui.headline('Wallet ready')
        qmp.picture(output, 'guided-restore-verified')
        ui.events.append({'action': 'vault-restore', 'screen': 'Wallet ready',
                          'actualDesktopInput': True, 'encryptedBackupVerified': True,
                          'optionalViewingDeclined': True, 'networkSubmission': False,
                          'mainnetAuthority': False})
    else:
        raise ValueError('This exercise is not available on the glass desktop: ' + str(mode))
    return ui.events


def extract(media, output, mode, seed):
    if mode == 'guided-setup': return helper().extract(media, output, 'create-setup', seed)
    if mode in SELF_TRANSACTIONS:
        return helper().extract(media, output, mode, seed)
    mapped = {'vault-create': 'create', 'vault-create-setup': 'create-setup', 'fork-wallet-setup': 'create-setup-recipient', 'vault-setup': 'setup', 'recipient-export': 'recipient-export', 'vault-restore': 'restore','public-trade-sign': 'public-trade-sign', 'public-weth-sign': 'public-weth-sign', 'robinhood-transfer-sign': 'robinhood-transfer-sign', 'robinhood-transfer-refuse': 'robinhood-transfer-refuse', 'hinkal-eth-deposit-sign': 'hinkal-eth-deposit-sign', 'hinkal-usdc-deposit-sign': 'hinkal-usdc-deposit-sign', 'owned-self-hinkal-proof-sign': 'owned-self-hinkal-proof-sign'}
    return helper().extract(media, output, mapped[mode], seed)
