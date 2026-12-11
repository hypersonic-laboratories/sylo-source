/**
 * The thumbs on posts, as Ideas has them: a thumbs up asks for more like the post and stays lit on it; a thumbs down takes the post off the
 * list at once and asks for fewer like it, with Undo. Your Sylo keeps both and steers the next posts by them (client protocol, rules 964 and
 * 965). What this device lit or unlit is kept here for the session; a thumbs up your Sylo holds comes back on the post itself (`row.lit`), so a relaunch lights it again.
 */
import { t } from "@lingui/core/macro";
import { create } from "zustand";

import { deletedWords } from "./model";
import type { FeedRow } from "./shape";

type Thumbs = {
  /** The posts the person lit on this device, this session. */
  liked: ReadonlySet<string>;
  /** The posts the person took a thumbs up off on this device, this session: they hide a thumb your Sylo still reports until it says otherwise. */
  unliked: ReadonlySet<string>;
  set: (post: string, on: boolean) => void;
  clear: () => void;
};

export const useFeedThumbs = create<Thumbs>()((set) => ({
  liked: new Set(),
  unliked: new Set(),
  set: (post, on) =>
    set((s) => {
      const liked = new Set(s.liked);
      const unliked = new Set(s.unliked);
      liked.delete(post);
      unliked.delete(post);
      (on ? liked : unliked).add(post);
      return { liked, unliked };
    }),
  clear: () => set({ liked: new Set(), unliked: new Set() }),
}));

/**
 * The posts shown lit: what the person lit or unlit here this session, over what your Sylo holds (`row.lit`, which comes back after a relaunch and on
 * another device). Their own tap wins until the app is closed, so the button never flickers back while the answer is on its way.
 */
export function litPosts(rows: readonly Pick<FeedRow, "id" | "lit">[], mine: Pick<Thumbs, "liked" | "unliked">): ReadonlySet<string> {
  const lit = new Set(mine.liked);
  for (const row of rows) {
    if (row.lit && !mine.unliked.has(row.id)) lit.add(row.id);
  }
  return lit;
}

/** What a thumbs up sends: `up` to light it, `none` to take it back. */
export const likeRating = (lit: boolean): "up" | "none" => (lit ? "none" : "up");

/** What the line with Undo says after posts left the list: a thumbs down says it heard, a delete says what went. */
export function leftWords(count: number, disliked: boolean): string {
  if (disliked) return count === 1 ? DISLIKED() : t`Got it. You'll see fewer posts like these.`;
  return deletedWords(count);
}

export const LIKED = () => t`Got it. You'll see more posts like this.`;
export const DISLIKED = () => t`Got it. You'll see fewer posts like this.`;
export const LIKE_FAILED = () => t`Couldn't save that.`;
