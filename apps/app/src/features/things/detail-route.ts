// Which page a Things link opens (./ThingDetail.tsx): the task page for a run, and for a task the list does not hold; the sheet for a to-do or a
// reminder. A reminder cancelled on its own page, or one that has fired, is no longer in the list, and its link must close the sheet rather than land
// on the task page's "can't find that", which is for tasks.
import { REMINDER_ID } from "@sylo/protocol/client/reminders";

export type DetailPage = "task" | "sheet";

export function detailPage(
  id: string,
  state: { readonly run: boolean; readonly found: boolean; readonly loading: boolean; readonly listed: number },
): DetailPage {
  if (state.run) return "task";
  if (REMINDER_ID.test(id)) return "sheet";
  return !state.found && !state.loading && state.listed > 0 ? "task" : "sheet";
}
