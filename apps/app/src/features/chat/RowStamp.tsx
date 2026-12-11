// The time between messages, drawn once for every thread that is the chat's screen: the main chat and a Remote session. A row gets one over it when it opens
// the conversation or comes STAMP_GAP or more after the row before it (`stampsBefore`, the same test and the same times `continuesRun` and `rowGap` use), and
// `stampOver` is the one place that is decided. What a thread knows about when a row was said is its `timeOf`.

import { createContext, use } from "react";
import { StyleSheet } from "react-native";

import { Text } from "@/ui";

import { timeOf as chatTimeOf, stampLabel, stampsBefore } from "./stamps";
import type { ChatItem } from "./store";

/** A time opens the stretch under it: more air above it than below. */
export const STAMP_ABOVE = 20;

/**
 * The time to draw over `item`, read at `now`, or null when none stands there. `timeOf` is when a row was said (undefined: not known, so the row under it opens a
 * stretch; no time at all for `item` itself: it gets none). The chat's own is the default.
 */
export function stampOver(
  prev: ChatItem | undefined,
  item: ChatItem,
  now: number,
  timeOf: (item: ChatItem | undefined) => number | undefined = chatTimeOf,
): string | null {
  const at = timeOf(item) ?? 0;
  return stampsBefore(timeOf(prev), at) ? stampLabel(at, now) : null;
}

/** The space above a row: its gap, or the room a time needs over a stretch when one stands there (none over the first row). */
export function topOf(gap: number, stamp: string | null, prev: ChatItem | undefined): number {
  return stamp && prev ? Math.max(gap, STAMP_ABOVE) : gap;
}

/**
 * When a row was said, for the time in its menu (a phone's hold, a computer's More): the thread's own clock, the same one that decides the time over it. The chat's is the
 * default; a Remote thread gives its own (a line of history with no time of its own has none to show). `undefined` and 0 are no time.
 */
export const RowTimes = createContext<(item: ChatItem | undefined) => number | undefined>(chatTimeOf);

/** What a row's message adds to its menu and bubble for its own time: `{ said }` when the thread knows when it was said, else nothing (spread it in). */
export function useSaidAt(item: ChatItem): { said?: number } {
  const at = use(RowTimes)(item);
  return at !== undefined && at > 0 ? { said: at } : {};
}

/** The time over a stretch of messages. It is not message text: a drag over the thread leaves it out of the selection. */
export function RowStamp({ label }: { label: string }) {
  return (
    <Text variant="footnote" color="tertiary" style={styles.stamp} maxFontSizeMultiplier={1.4}>
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  stamp: { textAlign: "center", marginBottom: 8, userSelect: "none" },
});
