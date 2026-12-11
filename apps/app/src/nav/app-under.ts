/**
 * A page opened by its address over the app (a reload, a link) has the app under it. The routes that lie over the app (a task's sheet, the live browser's panel,
 * an idea, the notes) are siblings of the app in the root stack and paint nothing of their own on the left of a wide window: reloaded on one of them, the stack
 * held that route alone, and the window's left half (the sidebar and the chat the panel sits beside) stayed blank until the route was closed. Pure (segments in,
 * an answer out); nav/use-app-under.ts reads the segments and puts the chat under.
 *
 *   opensWithoutApp(["browser"])            // true: the stack has only the live browser
 *   opensWithoutApp(["(app)", "chat"])      // false
 */

/** The root stack's routes that lie over the app rather than being it. */
const OVER_THE_APP: readonly string[] = [
  "browser",
  "task",
  "routine",
  "idea",
  "notes",
  "feed-instructions",
  "history",
  "report-reply",
  "mac-setup",
  "manage-apps",
];

export function opensWithoutApp(segments: readonly string[]): boolean {
  const first = segments[0];
  return first !== undefined && OVER_THE_APP.includes(first);
}
