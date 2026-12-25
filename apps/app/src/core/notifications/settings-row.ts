// Settings' Notifications row: shown while the phone has not allowed notifications, so the person who wants them has a place to turn them on
// (a person who never signs a routine or starts a task is never prompted). Pressing it is the person's own ask, so the system's prompt may
// show from it; where the system will not show it again, it opens the phone's notification settings for this app instead (./open-settings.ts).
import type { NotificationsCore, NotificationsSnapshot } from "./notifications-core.ts";

/** What keeps the row there: `undetermined` (never asked) or `denied`, and nothing when it allows them or there is nothing to ask. */
export function notificationsRowState(snapshot: Pick<NotificationsSnapshot, "permission">): "undetermined" | "denied" | undefined {
  return snapshot.permission === "undetermined" || snapshot.permission === "denied" ? snapshot.permission : undefined;
}

/** What a press does, by what the phone says: asks while the system will still show its prompt, else opens the phone's notification settings for this app. */
export function rowPress(snapshot: Pick<NotificationsSnapshot, "permission" | "canAskAgain">): "ask" | "settings" | undefined {
  if (snapshot.permission === "undetermined" || (snapshot.permission === "denied" && snapshot.canAskAgain)) {
    return "ask";
  }
  return snapshot.permission === "denied" ? "settings" : undefined;
}

/** Whether notifications are off on this phone (never asked, or refused): the row is there, and what only notifications use is not. */
export function notificationsAreOff(snapshot: Pick<NotificationsSnapshot, "permission">): boolean {
  return notificationsRowState(snapshot) !== undefined;
}

/** A press on the row. */
export async function pressNotificationsRow(core: Pick<NotificationsCore, "getSnapshot" | "ask">, openSettings: () => Promise<void> | void): Promise<void> {
  const press = rowPress(core.getSnapshot());
  if (press === "ask") {
    await core.ask();
  } else if (press === "settings") {
    await openSettings();
  }
}
