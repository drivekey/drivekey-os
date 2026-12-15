#!/usr/bin/python3
"""Fixed combined-profile graphical session; never imports executable USB data."""
import json
import hashlib
import os
from pathlib import Path
import resource
import subprocess
import sys

PROFILE = 'ethereum-solana-hinkal-usb-v1'
SCOPES = ['setup', 'customer-enrollment', 'hinkal-vault', 'hinkal-enrollment', 'hinkal-viewing', 'hinkal-recipient', 'hinkal-payment',
          'hinkal-swap', 'hinkal-withdrawal', 'hinkal-usdc-deposit', 'hinkal-eth-deposit', 'cctp-direct', 'trade', 'weth-conversion', 'robinhood-transfer', 'dashboard',
          'owned-self-hinkal-payment', 'owned-self-hinkal-withdrawal', 'owned-self-hinkal-swap',
          'owned-self-hinkal-transaction', 'owned-self-hinkal-withdrawal-transaction', 'owned-self-hinkal-swap-transaction']


def validate_usb_diagnostic(value):
    if not isinstance(value, dict) or value.get('kind') != 'drivekey-usb-broker':
        raise ValueError('Wrong combined broker')
    if value.get('profile') != PROFILE or value.get('allowedScopes') != SCOPES:
        raise ValueError('Wrong combined scope')
    for name, expected in [('launchPassed', True), ('inputRead', False),
                           ('fundingReady', False), ('bridgeSupported', False)]:
        if value.get(name) is not expected:
            raise ValueError('Combined startup policy failed: ' + name)


def startup_failure_diagnostic(raw):
    """Only bounded public startup stages/counters; never print raw child data."""
    result = {'kind': 'drivekey-usb-startup-rejected', 'phase': 'unavailable', 'inputRead': False}
    try:
        if not isinstance(raw, str) or len(raw) > 8192: return result
        value = json.loads(raw)
        if not isinstance(value, dict) or value.get('kind') != result['kind'] or value.get('inputRead') is not False: return result
        if value.get('phase') in ('invocation', 'core-policy', 'inventory', 'profile', 'complete'): result['phase'] = value['phase']
        if value.get('failure') in ('none', 'timeout', 'output-limit', 'unavailable', 'rejected'): result['failure'] = value['failure']
        if type(value.get('elapsedMs')) is int and 0 <= value['elapsedMs'] <= 10000000: result['elapsedMs'] = value['elapsedMs']
        progress = value.get('progress')
        if isinstance(progress, dict) and progress.get('stage') in ('manifest', 'entries', 'inventory', 'markers', 'environment', 'complete') and all(type(progress.get(k)) is int and 0 <= progress[k] <= 10**12 for k in ('entries', 'bytes', 'elapsedMs')):
            result['progress'] = {k: progress[k] for k in ('stage', 'entries', 'bytes', 'elapsedMs')}
    except (ValueError, TypeError): pass
    return result


def main():
    if sys.platform != 'linux' or os.getuid() != 1000 or sys.argv[1:] or resource.getrlimit(resource.RLIMIT_CORE) != (0, 0):
        raise ValueError('Unprivileged guarded offline session required')
    if Path('/etc/drivekey-usb-profile').read_text().strip() != PROFILE or Path('/etc/drivekey-hinkal-only').exists():
        raise ValueError('Wrong image profile')
    command = ['/usr/bin/python3', '-I', '-B', '/opt/drivekey/drivekey-candidate-broker.py', '--diagnose']
    result = subprocess.run(command, capture_output=True, text=True, timeout=150, check=False)
    if result.returncode:
        print('DRIVEKEY_USB_STARTUP_REJECTED ' + json.dumps(startup_failure_diagnostic(result.stdout)), flush=True)
        raise ValueError('Fixed combined broker rejected startup before command input')
    validate_usb_diagnostic(json.loads(result.stdout))
    # Only now, after the broker self-check has passed, is any desktop code loaded (same order as before).
    sys.path.insert(0, '/opt/drivekey')
    import tkinter as tk
    from drivekey_glass import Stage, play_intro
    from drivekey_usb_desktop import UsbDesktop
    root = tk.Tk(); root.configure(bg='#070A22')
    root.overrideredirect(True)
    width, height = root.winfo_screenwidth(), root.winfo_screenheight()
    root.geometry(f'{width}x{height}+0+0')
    stage = Stage(root); stage.pack(fill='both', expand=True)
    root.update_idletasks(); stage.layout()
    # Park the pointer in the corner so it never rests over the content, and keep it hidden until the mouse moves.
    try:
        root.configure(cursor='none'); stage.configure(cursor='none')
        root.event_generate('<Motion>', warp=True, x=width - 1, y=height - 1)
        def reveal(_event=None):
            try: root.configure(cursor=''); stage.configure(cursor='')
            except tk.TclError: pass
        root.after(1500, lambda: root.bind('<Motion>', reveal, add='+'))
    except tk.TclError: pass
    def ready():
        root.update_idletasks()
        print('DRIVEKEY_USB_DESKTOP_READY ' + json.dumps({'uid': os.getuid(), 'width': root.winfo_width(),
              'height': root.winfo_height(), 'imageId': Path('/etc/drivekey-interactive-image').read_text().strip(),
              'contentsSha256': hashlib.sha256(Path('/opt/drivekey/candidate-contents.json').read_bytes()).hexdigest(),
              'profile': PROFILE, 'fundingReady': False}), flush=True)
    def build():
        UsbDesktop.trace_enabled = True      # screen name and control order only, for the test bench
        app = UsbDesktop(root, stage)
        root.bind('<Control-Alt-q>', lambda _: app.shutdown())
        root.bind('<Control-Alt-Q>', lambda _: app.shutdown())
        # Read what is on the USB once, so Home opens with the real state. Ready is announced after that.
        app.refresh('Home')
        def settled(waited=0):
            if app.busy and waited < 150000: root.after(200, lambda: settled(waited + 200))
            else: root.after(900, ready)
        root.after(400, settled)
    play_intro(stage, build)
    root.mainloop()


if __name__ == '__main__':
    main()
