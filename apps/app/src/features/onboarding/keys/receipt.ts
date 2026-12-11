/**
 * What the Keys step says is true of this device's keys, from what src/core reports of them (core/device/making.ts, the custody it reads off
 * the device) and where the app runs. Every sentence names only what exists in this build: the device key and where it truly lives, the key an
 * approval asks with under its true name (no "Passkey" until passkeys exist), and the Emergency Kit as what comes next. Pure: the screen sets
 * the words as it likes.
 *
 *   keysTruth(custody, "start", { os: "ios", family: "iPhone", desktop: false, biometry: "Face ID" })
 *   // { made: "Made on this iPhone", key: { …, where: "In this iPhone's Secure Enclave." }, presence: { title: "Face ID", … }, kit: … }
 */

import { t } from "@lingui/core/macro";
import type { Custody } from "../../../core/device/app-device";
import type { MadeHow } from "../../../core/device/making";

/** Where the app runs, as the receipt names it. */
export interface KeysPlace {
  readonly os: "ios" | "android" | "web";
  /** The device as people say it: "iPhone", "iPad", "Mac", "phone", "tablet", or "browser" on the web (keys/mock.ts `deviceFamily`). */
  readonly family: string;
  /** The desktop app's window (the web build in Tauri): its storage is the app's on this computer, not a browser's. */
  readonly desktop: boolean;
  /** What iOS calls its biometric here ("Face ID", "Touch ID"), when it said; anything else is ignored. */
  readonly biometry: string | null;
}

export interface KeysRow {
  readonly title: string;
  readonly line: string;
}

export interface KeysTruth {
  /** The receipt's headline: "Made on this iPhone", "Made in this browser". */
  readonly made: string;
  /** The device key: what it is for (the explainer), and where it lives (the receipt). */
  readonly key: KeysRow & { readonly where: string };
  /** The key an approval asks with, under its true name, or the plain fact that nothing is asked here. */
  readonly presence: KeysRow & { readonly receipt: string };
  /** The Emergency Kit: next on a first device; what added this one on a second. Where another device added it, that device instead. */
  readonly kit: KeysRow;
  /** Where this device is in the words "lose this …": the device on the web, as nobody says "lose this browser". */
  readonly lost: string;
}

/** "this iPhone", "this browser", "this computer". */
function thisOne(place: KeysPlace): string {
  if (place.os === "web") return place.desktop ? t`this computer` : t`this browser`;
  const family = place.family;
  return t`this ${family}`;
}

/** Where the device key lives, truly, from the custody src/core read off it. */
export function keyWhere(custody: Custody | undefined, place: KeysPlace): string {
  const here = thisOne(place);
  if (custody === undefined) return t`On ${here}.`;
  if (custody.keys.kind === "dev") {
    if (place.os === "web") return place.desktop ? t`In this app's storage on this computer, in software.` : t`In this browser's storage, in software.`;
    return t`In software on ${here}.`;
  }
  switch (custody.keys.level) {
    case "secure-enclave":
      return t`In ${here}'s Secure Enclave.`;
    case "strongbox":
      return t`In ${here}'s StrongBox chip.`;
    case "tee":
      return t`In ${here}'s secure hardware.`;
    case "tpm":
      return t`In ${here}'s TPM.`;
    case "software":
      return place.desktop ? t`In software on ${here}, kept by your account.` : t`In software, as a simulator or emulator keeps them.`;
    case undefined:
      // kept before its level was recorded: the platform's key store, with nothing said of the hardware, so nothing claimed of it
      return t`In ${here}'s key store.`;
  }
}

/** The biometric's true name: what iOS says it is, or both where it didn't say; Android's could be a fingerprint or a face. */
function biometricName(place: KeysPlace): string {
  if (place.os === "ios") return place.biometry === "Face ID" || place.biometry === "Touch ID" ? place.biometry : t`Face ID or Touch ID`;
  return t`Fingerprint or face`;
}

/** The key an approval asks with now, under its true name; where none asks, saying so. */
export function presenceRow(custody: Custody | undefined, place: KeysPlace): KeysRow & { readonly receipt: string } {
  if (custody === undefined) {
    // not read: nothing known of what an approval asks for (a browser asks nothing), so nothing said of it
    return { title: t`Approvals`, line: t`Signed on this device.`, receipt: t`Approvals: signed on this device.` };
  }
  if (custody.keys.kind === "platform" && custody.keys.level === "software") {
    return { title: t`Approvals`, line: t`Signed by a software key that asks for nothing.`, receipt: t`Approvals: signed with no check.` };
  }
  switch (custody.approvals) {
    case "biometric": {
      const name = biometricName(place);
      return { title: name, line: t`Asked before each approval.`, receipt: t`Approvals: ${name}.` };
    }
    case "passcode": {
      const name = place.os === "android" ? t`Screen lock` : t`Passcode`;
      const what = place.os === "android" ? t`your PIN, pattern or password` : t`this device's passcode`;
      return { title: name, line: t`Asked before each approval: ${what}.`, receipt: t`Approvals: ${what}.` };
    }
    case "background":
    case "none":
      if (custody.movable) {
        return { title: t`Approvals`, line: t`Wait until its keys are in its secure hardware.`, receipt: t`Approvals: waiting on its secure hardware.` };
      }
      return {
        title: t`No extra check`,
        line:
          place.os === "web"
            ? place.desktop
              ? t`This computer signs approvals without asking.`
              : t`This browser signs approvals without asking.`
            : t`Approvals are signed without asking.`,
        receipt: t`Approvals: signed with no extra check.`,
      };
  }
}

export function keysTruth(custody: Custody | undefined, how: MadeHow, place: KeysPlace): KeysTruth {
  const here = thisOne(place);
  const lost = place.os === "web" ? t`device` : place.family;
  return {
    made: place.os === "web" && !place.desktop ? t`Made in this browser` : t`Made on ${here}`,
    key: { title: t`Device key`, line: t`Proves it's you, from ${here}.`, where: keyWhere(custody, place) },
    presence: presenceRow(custody, place),
    kit:
      how === "join"
        ? { title: t`Emergency Kit`, line: t`Your 24 words added ${here} to your account.` }
        : how === "pair"
          ? { title: t`Your other device`, line: t`Added ${here} to your account.` }
          : { title: t`Emergency Kit`, line: t`Next: 24 words, in case you lose this ${lost}.` },
    lost,
  };
}

/** "0.4 s", "1.2 s", "12 s", "under 0.1 s": how long something took, as a receipt says it. */
export function seconds(ms: number): string {
  if (ms < 50) return t`under 0.1 s`;
  const s = ms / 1000;
  const amount = s < 10 ? (Math.round(s * 10) / 10).toFixed(1) : String(Math.round(s));
  return t`${amount} s`;
}
