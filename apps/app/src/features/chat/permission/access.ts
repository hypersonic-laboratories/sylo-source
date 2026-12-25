// Location and notifications as the person turns them on after the guided start: in Settings, or from a PermissionAsk card their Sylo writes when they
// ask in the chat (client protocol, change `permission_ask`). Nothing here asks the phone by itself: a press is the person's own, so the system's
// prompt may show from it; where the system will not show it again, a press opens the phone's settings instead: this app's page, or its notification page.
import { t } from "@lingui/core/macro";
import type { LocationAccess } from "../onboarding/place";

/** What a press does by what the phone says: ask while the system will still show its prompt, else open the phone's settings; nothing once it is on. */
export function locationPress(access: LocationAccess | undefined): "ask" | "settings" | undefined {
  if (access === undefined || access.state === "granted") return undefined;
  return access.state === "undetermined" || access.canAskAgain ? "ask" : "settings";
}

export type PermissionKind = "location" | "notifications";

/** The words the row and the card share, by what a press does: what it is for in a line, then the tap. */
export function locationWords(press: "ask" | "settings"): { readonly line: string; readonly hint: string } {
  return press === "ask"
    ? { line: t`Tap to allow location`, hint: t`Asks your phone to allow location` }
    : { line: t`Allow it in your phone’s settings`, hint: t`Opens your phone’s settings` };
}

/** What each permission is for, said plainly on its card. */
export const askLine = (kind: PermissionKind): string =>
  kind === "location"
    ? t`Turn on location for local answers, like the weather, places nearby and your time zone.`
    : t`Turn on notifications so your Sylo can tell you when something needs you.`;

export const onLine = (kind: PermissionKind): string => (kind === "location" ? t`Location is on` : t`Notifications are on`);
