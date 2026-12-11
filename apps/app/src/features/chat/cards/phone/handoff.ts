/**
 * Handing a text or a call to the phone: the only honest way an app can do either. iOS lets no app
 * send a text or place a call on its own, and none can read your messages or your call history, so
 * a draft opens Messages (an `sms:` link, the words filled in) or the call prompt (a `tel:` link),
 * and you tap Send or Call there. Nothing here can know whether you did.
 *
 *   const can = phoneApps();                       // 'phone' on iOS, Android and a phone's browser; 'desktop' on a computer's
 *   await openLink(smsLink(nora.number, body));    // true once the link was handed over, false if this device can't
 *   await copyText(body);                          // the way to your phone when this device has no Messages
 *
 * - The web follows the device: a phone's browser hands the same links to its apps; a computer's
 *   has no Messages or phone to open (or none it can promise), so the card says so and offers a
 *   copy instead of a link that may do nothing.
 * - The body goes in the link once, encoded, and nowhere else: never logged, never in the record.
 */
import { Platform } from "react-native";

import { openSystem } from "@/core/links/open-url";
import { writeDeviceClipboard } from "@/core/platform/device-clipboard";

export type PhoneApps = "phone" | "desktop";

/** Whether this device has a Messages and a phone to hand a draft to. */
export function phoneApps(): PhoneApps {
  if (Platform.OS !== "web") return "phone";
  const nav = (globalThis as { navigator?: { userAgent?: string; maxTouchPoints?: number } }).navigator;
  const ua = nav?.userAgent ?? "";
  // a phone or a tablet's browser (iPadOS says "Macintosh", but has touch points)
  return /iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1) ? "phone" : "desktop";
}

/** iOS reads the body after "&", everyone else after "?" (the web asks its own platform). */
function bodyJoin(): "&" | "?" {
  if (Platform.OS === "ios") return "&";
  if (Platform.OS === "web") {
    const ua = (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent ?? "";
    return /iPhone|iPad|iPod|Macintosh/.test(ua) ? "&" : "?";
  }
  return "?";
}

/** `sms:+16475550163&body=…` (iOS) or `…?body=…` (Android, other browsers). */
export function smsLink(number: string, body: string): string {
  return `sms:${number}${bodyJoin()}body=${encodeURIComponent(body)}`;
}

/** `tel:+14165550118`. */
export function telLink(number: string): string {
  return `tel:${number}`;
}

/**
 * Hand the link to the device: true once it was handed over (Messages or the call prompt is
 * opening), false when nothing here can open it (the simulator has no Phone). The web opens it in
 * place, so no empty tab is left behind. It goes through the one opener (`core/links`), so the desktop app's
 * window, which cannot navigate to a `sms:` or `tel:` address itself, hands it to the system too.
 */
export function openLink(url: string): Promise<boolean> {
  return openSystem(url);
}

/** Copy for your phone (the words, or the number); true only once it's on the clipboard. */
export function copyText(text: string): Promise<boolean> {
  return writeDeviceClipboard(text);
}
