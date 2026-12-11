// The web build's interim device, retired in a browser that logs in through a phone (core/companion/web-login.ts). What the browser kept of
// the device it made before goes: its record, which for a dev device is its file holding the account's root key and the device's keys in the
// clear, the spare and any set aside; and with them the session that device signed in with (signed out at the backend where it can be) and
// what that account left here, its profile and its phone check. A browser whose account had no other device can't reach it again.
import { forgetCredential, loadCredential } from "../auth/credentials.ts";
import { forgetPhoneChecked } from "../auth/phone-step.ts";
import { forgetProfile } from "../onboarding/profile.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { dropKeptDevices } from "./shelf.ts";

/** Ends the interim device's session at the backend; a session that doesn't end lapses unused. */
export type SignOutSession = (session: string) => Promise<void>;

/**
 * Drops what an interim web device left in `store`, when it left anything: true when it did. A browser that never made one, or whose was
 * dropped already, loses nothing, so the login and profile a companion keeps stay.
 */
export async function retireInterimDevice(store: DeviceStore, signOut?: SignOutSession): Promise<boolean> {
  const credential = await loadCredential(store).catch(() => undefined);
  const hadDevice = await dropKeptDevices(store);
  if (!hadDevice && credential === undefined) {
    return false;
  }
  await Promise.all([forgetCredential(store), forgetProfile(store), forgetPhoneChecked(store)]);
  // Not waited for: a backend out of reach would hold up the sign-in page, and the session lapses unused anyway.
  if (credential?.kind === "session" && signOut !== undefined) {
    void signOut(credential.session).catch(() => undefined);
  }
  return true;
}
