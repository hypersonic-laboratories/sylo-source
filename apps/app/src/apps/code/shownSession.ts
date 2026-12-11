/** Which session Remote shows when its address names none, apart from the screen so it is tested without one. */
import { chosenSession } from "./kept";
import { type Mark, partition } from "./marks";
import { folded, inOrder, type Session } from "./model";

/**
 * The session named, else the one left open, else the one already on show, else the newest of those the list shows (only when nothing is on show). A put-away or deleted session is chosen only by being named (an address
 * can name one that was put away, which is listed under Archived), and what was left open is forgotten once it is put away or deleted.
 */
export function sessionToShow(input: {
  readonly named: string | undefined;
  readonly left: string | undefined;
  readonly sessions: readonly Session[];
  readonly loaded: boolean;
  /** the session on show now: kept while it is still listed, so a newer session never replaces a thread being read */
  readonly shown?: string | undefined;
  readonly marks: Readonly<Record<string, Mark>>;
}): string | undefined {
  const { listed } = partition(inOrder(folded(input.sessions)), input.marks);
  return chosenSession({
    named: input.named,
    // marks are known on this device before the host's list arrives, so a put-away or deleted one is dropped here and not only once it is listed
    left:
      input.left !== undefined && (input.marks[input.left]?.archived !== undefined || input.marks[input.left]?.deleted !== undefined) ? undefined : input.left,
    // what was left open comes back only while it is listed: not once it is put away or deleted
    listed: listed.map((s) => s.key),
    loaded: input.loaded,
    shown: input.shown,
    first: listed[0]?.key,
  });
}
