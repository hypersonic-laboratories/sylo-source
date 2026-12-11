/**
 * The app's one live reminders list (./live-reminders.ts), and its link to the session's chat.
 *
 *   const unlink = linkReminders(chat);   // session/SessionBridge.tsx, beside the to-dos' link
 *   liveReminders                         // ./reminder-store.ts reads it wherever the build isn't the sample-data one
 *
 * It outlives the screens, as the chat's connection does: a reminder cancelled in one place is gone from the other.
 */
import { LiveReminders, type RemindersLink } from "./live-reminders";

export const liveReminders = new LiveReminders();

/** Reads `chat`'s reminders for as long as it is the session's. Returns the unlink. */
export function linkReminders(chat: RemindersLink): () => void {
  liveReminders.link(chat);
  return () => liveReminders.unlink(chat);
}
