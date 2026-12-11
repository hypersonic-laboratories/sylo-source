/**
 * This Mac's activity as the page holds it. The log stays on the Mac: the page reads it through
 * `hands_activity` (newest first, a page at a time) and has no command that changes it.
 *
 *   await readActivity();          // the newest page, merged with what is held; again whenever the Mac's status moves
 *   await readOlder();             // the page before the oldest held
 *
 * What the page holds is what the Mac answered: a read that fails keeps what was there and says so, never an empty log in its place.
 */
import { create } from "zustand";

import { type ActivityEntry, MAX_ACTIVITY } from "@/core/desktop/hands-commands";

import { merged, olderThan } from "./activity";
import { hands } from "./store";

type ActivityStore = {
  entries: readonly ActivityEntry[];
  /** undefined: not read yet. */
  read: "ok" | "failed" | undefined;
  /** A read is out. */
  reading: boolean;
  /** The last page came back full, so the Mac may hold older entries. */
  more: boolean;
};

export const useActivity = create<ActivityStore>()(() => ({ entries: [], read: undefined, reading: false, more: false }));

let latest = 0;

async function readPage(before: number | undefined): Promise<void> {
  const mine = ++latest;
  useActivity.setState({ reading: true });
  const answer = await hands.activity(MAX_ACTIVITY, before);
  // a read that a newer one overtook says nothing the newer one won't
  if (mine !== latest) return;
  if (!answer.ok) {
    useActivity.setState({ read: "failed", reading: false });
    return;
  }
  const held = useActivity.getState().entries;
  const full = answer.entries.length >= MAX_ACTIVITY;
  useActivity.setState({
    entries: merged(held, answer.entries),
    read: "ok",
    reading: false,
    // only the older page says whether there is more behind it; a newer read leaves what an older one learned
    more: before === undefined && held.length > 0 ? useActivity.getState().more : full,
  });
}

/** Reads the newest entries again, keeping the older pages already read. */
export function readActivity(): Promise<void> {
  return readPage(undefined);
}

/** Reads the page before the oldest entry held. */
export function readOlder(): Promise<void> {
  const before = olderThan(useActivity.getState().entries);
  return before === undefined ? readActivity() : readPage(before);
}
