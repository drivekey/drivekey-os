import profile from '../packaging/usb-profile.json';
import {parseStrictPublicJson} from '../core/strict-public-json';

export const USB_PROFILE = profile.profile;
export const USB_SCOPES = Object.freeze([...profile.allowedScopes]);

/** Installed inventory is larger than a removable-media exchange request.
 * Its own finite budget never changes command/request parser limits. */
export function parseInstalledUsbManifest(bytes: Uint8Array) {
  if (bytes.byteLength > 16 * 1024 * 1024) throw Error('USB manifest exceeds limit.');
  return parseStrictPublicJson(new TextDecoder('utf-8', {fatal: true}).decode(bytes), 16 * 1024 * 1024, 262144);
}

/** The installed manifest is read only after the existing full inventory check.
 * Neither removable media nor a command may select another product profile. */
export function assertCombinedUsbProfile(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('USB profile manifest missing.');
  const m = value as Record<string, unknown>;
  if (m.kind !== 'drivekey-unfunded-security-candidate' || m.schemaVersion !== 1 || m.profile !== USB_PROFILE ||
      JSON.stringify(m.allowedScopes) !== JSON.stringify(USB_SCOPES) ||
      m.signed !== false || m.bootValidated !== false || m.fundingReady !== false || m.productionReady !== false) {
    throw Error('USB product profile or qualification state differs.');
  }
}

export function assertCombinedUsbInstallation(marker: string, manifest: unknown) {
  if (marker !== USB_PROFILE + '\n') throw Error('Wrong installed USB product profile.');
  assertCombinedUsbProfile(manifest);
  return manifest;
}
