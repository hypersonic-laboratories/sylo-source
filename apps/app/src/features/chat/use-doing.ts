/**
 * The header's status line with the chat's tasks in it (./doing.ts), for the chat on screen: the main chat's tasks, or the side chat's. The
 * clock that moves from one task's line to the next ticks only while two or more are at work and Chat is on screen.
 *
 *   const { status, taskOf } = useHeaderDoing(turnStatus);   // taskOf: which task a line names, for the tap that opens it
 *
 * Each line stays at least DWELL_MS before the next replaces it (./dwell): a run of quick steps never flickers past unread.
 */
import { useEffect, useMemo, useState } from "react";

import { useScreenFocused } from "@/design";
import { useCurrentSideChat } from "@/features/sidechats/store";
import { useBook } from "@/features/things/run-link";
import { type DoingTask, doingTasks, headerDoing, ROTATE_MS } from "./doing";
import { useDwell } from "./dwell";

export function useHeaderDoing(turnStatus: string): { readonly status: string; readonly taskOf: ReadonlyMap<string, string> } {
  const thread = useCurrentSideChat()?.id ?? null;
  // why not the book: this is read by the chat's whole screen, which drew again for every step of every task
  const tasks = useBook((book) => doingTasks(book, thread), sameTasks, [thread]);
  const focused = useScreenFocused();
  const at = useRotation(tasks.length > 1 && focused);
  // every line on show names its task, so a tap on a line still held a moment after the next came opens the one it says
  const taskOf = useMemo(() => new Map(tasks.map((t) => [t.line, t.id])), [tasks]);
  // each line stays at least DWELL_MS (./dwell), so quick steps never flicker past the header unread
  const status = useDwell(headerDoing(turnStatus, tasks, at).status);
  return { status, taskOf };
}

function sameTasks(a: readonly DoingTask[], b: readonly DoingTask[]): boolean {
  return a.length === b.length && a.every((task, i) => task.id === b[i]?.id && task.line === b[i]?.line);
}

/** A clock that moves once every `ROTATE_MS` while `on`, and stands still otherwise. */
function useRotation(on: boolean): number {
  const [at, setAt] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setAt(Date.now());
    const id = setInterval(() => setAt(Date.now()), ROTATE_MS);
    return () => clearInterval(id);
  }, [on]);
  return at;
}
