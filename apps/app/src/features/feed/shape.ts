/**
 * What the Feed screen draws and what it can do, whichever build it is in: ./live.ts gives it from your Sylo's feed, ./sample.ts from samples.
 * The screen asks nothing about the build; it draws a `FeedSource`.
 */
import type { FeedBasis } from "@sylo/protocol/client/feed";

import type { TopicIconKey } from "../../ui/topic-icons";
import type { SaveBrief } from "./brief-store";

/** A page a post rests on: the site of its stored address, and the address a tap opens (never the labels the model wrote). */
export type FeedChip = { site: string; url: string };

/** A picture of a post: its size and words from the wire (the bytes come apart, ./media-store.ts), and the site of the page it came from. */
export type FeedPicture = { id: string; w: number; h: number; alt: string; tone?: string; site: string; url: string };

/** A card in place of pictures: its caption, the block it draws (read again by the screen, never trusted), and the page its figures come from. */
export type FeedCardRow = { title: string; ui: string; site: string; url: string };

/** A post as the list draws it. Its words are plain text, held exactly as they came. */
export type FeedRow = {
  id: string;
  title: string;
  body: string;
  icon: TopicIconKey;
  /** When it was made, in ms. */
  at: number;
  sources: FeedChip[];
  /** Its pictures in the order drawn, or none; a post with a card has none. */
  media: FeedPicture[];
  card?: FeedCardRow;
  /** Why it was made, when it says (a getting-started post does not). */
  why?: { text: string; basis: readonly FeedBasis[] };
  /** Whether a thumbs up or down is offered on it: a post picked from the web, not a getting-started post, one asked for in a chat or the inbox brief. */
  rates: boolean;
  /** Whether your Sylo holds a thumbs up on it (rule 964): lit again after a relaunch, on another device. */
  lit: boolean;
};

/** Where the list stands: `loading` before the first page, `empty` with nothing in it, and why it can't be read otherwise. */
export type FeedPhase = "loading" | "ready" | "empty" | "locked" | "offline" | "unavailable" | "busy" | "ended";

export type FeedSource = {
  phase: FeedPhase;
  /** In the person's order: newest first until they move a post. */
  posts: FeedRow[];
  /** An update is going (the person's pull, the open one, a changed brief): with no posts held yet the screen shows the first post's bones. */
  generating: boolean;
  more: boolean;
  loadingMore: boolean;
  /** The person pulled and the answer is on its way. */
  pulling: boolean;
  /** The person's own pull is looking for new posts and none has come yet: the screen says "Refreshing…" and nothing more. */
  refreshing: boolean;
  /** One muted line at the top of the list: what became of the last update the person asked for. */
  notice: string | null;
  /** The line carries one quiet "Try again" (the update did not go through or did not finish). */
  noticeRetry?: boolean;
  /** One calm line over posts that are held while the feed cannot be brought up to date (refused, signed out, app too old); null when current. */
  standing: string | null;
  /** This device cannot use the feed (login over, phone not set up, app too old): no Customize and no pull. A list refused for now is not it. */
  blocked: boolean;
  /** What to do, for a phone that is not set up yet (the page says it in place of its general words). */
  setupWords: string | null;
  /** What was just deleted, said in words, which Undo takes back. */
  undo: { words: string; run: () => void; dismiss: () => void } | null;
  /** What the feed covers, as your Sylo last said it; undefined until it has. `edited` is false while it is still the starting words. */
  brief: { text: string; edited: boolean } | undefined;
  /** Sends the person's own words as the brief: true when your Sylo took them. Null where nothing can be sent. */
  saveBrief: SaveBrief | null;
  /** Deletes a post: it goes at once, and comes back with `undo`. */
  remove: (post: string) => void;
  /** The posts this device gave a thumbs up (./thumbs.ts). */
  liked: ReadonlySet<string>;
  /** A thumbs up on a post, or off again: more posts like it come. Null where your Sylo does not take thumbs yet; no thumbs show then. */
  like: ((post: string) => void) | null;
  /** A thumbs down: the post goes at once, fewer like it come, and `undo` brings it back. Null as `like` is. */
  dislike: ((post: string) => void) | null;
  loadMore: () => void;
  /** Asks for an update. `open` is silent; `pull` (the person asks) may leave a notice. */
  refresh: (trigger: "open" | "pull") => void;
  /** Reads the list again (Try again). */
  retry: () => void;
};
