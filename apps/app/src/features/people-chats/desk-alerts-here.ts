/**
 * The desktop app's alerts for the chats with people (./desk-alerts.ts) as the session links them, in the window alone and only where it has chats: the
 * person's contacts read when an alert is drawn, the chat the main column shows (./desk-pane.ts), the window's focus, the app's previews value, and the app's
 * own notifications (core/desktop/app.ts).
 */
import type { Chats } from "@/core/chats/face";
import { readDesktopPreviews, showDesktopNotice } from "@/core/desktop/app";
import type { People } from "@/core/people/people";
import { chatPeople } from "./chat-people";
import { CHATS_LINK, type DeskAlerts, linkDeskAlerts } from "./desk-alerts";
import { usePane } from "./desk-pane";

export { CHATS_LINK, type DeskAlerts };

/** Links the alerts to the session's chats and its people; gives what stops them. */
export function deskAlertsHere(chats: Chats, people: Pick<People, "contacts"> | undefined): DeskAlerts {
  return linkDeskAlerts({
    chats,
    people: async () => {
      const read = await people?.contacts().catch(() => undefined);
      return read?.state === "ready" ? chatPeople(read.contacts, true) : undefined;
    },
    shown: () => usePane.getState().shown,
    looking: () => typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus(),
    previews: readDesktopPreviews,
    show: (notice) => void showDesktopNotice(notice),
  });
}
