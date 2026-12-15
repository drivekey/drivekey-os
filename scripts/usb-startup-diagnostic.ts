const phases = ['invocation', 'core-policy', 'inventory', 'profile', 'complete'] as const;
export type UsbStartupPhase = typeof phases[number];
/** Startup runs before command input. Never include child output or error text. */
export function usbStartupFailure(phase: unknown, launch?: unknown) {
  const result: Record<string, unknown> = {kind: 'drivekey-usb-startup-rejected',
    phase: phases.includes(phase as UsbStartupPhase) ? phase : 'invocation',
    launchPassed: false, inputRead: false, fundingReady: false};
  const value = launch as Record<string, any> | undefined;
  if (!value || !['none', 'timeout', 'output-limit', 'unavailable', 'rejected'].includes(value.failure)) return result;
  result.failure = value.failure;
  if (Number.isSafeInteger(value.elapsedMs) && value.elapsedMs >= 0) result.elapsedMs = value.elapsedMs;
  const p = value.progress;
  if (p && ['manifest', 'entries', 'inventory', 'markers', 'environment', 'complete'].includes(p.stage) &&
      ['entries', 'bytes', 'elapsedMs'].every(k => Number.isSafeInteger(p[k]) && p[k] >= 0) && p.entries <= 20000) {
    result.progress = {stage: p.stage, entries: p.entries, bytes: p.bytes, elapsedMs: p.elapsedMs};
  }
  return result;
}
