/**
 * The tasks the Background tasks sheet lists for one chat: the Tasks tab's own things (features/things/live-model.ts), narrowed to the chat on
 * screen, so a row in the sheet is the row in the tab. Pure, so which tasks the sheet holds, and in what order, is tested without a screen.
 *
 *   const { running, doneToday } = sheetThings(source.things, chatKey(thread), now);
 */
import type { Thing } from "../things/types";
import { isClosed } from "../things/types";

import { chatKey } from "./sheet";

export type SheetThings = {
  /** Running or waiting on the person, the one that waits first. */
  readonly running: readonly Thing[];
  /** Ended since midnight (the device's day), newest first. */
  readonly doneToday: readonly Thing[];
};

export function sheetThings(things: readonly Thing[], key: string, now: number): SheetThings {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const from = day.getTime();
  const here = things.filter((thing) => thing.todo === undefined && thing.chat !== undefined && chatKey(thing.chat.thread) === key);
  const waiting = here.filter((thing) => thing.state === "needs");
  const going = here.filter((thing) => thing.state === "on");
  const done = here.filter((thing) => isClosed(thing.state) && (thing.closedAt ?? 0) >= from).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  return { running: [...waiting, ...going], doneToday: done };
}
