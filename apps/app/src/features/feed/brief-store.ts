/**
 * What the Feed instructions sheet reads and does, published by the Feed screen while it shows: the brief as your Sylo last said it, and the
 * one way to change it. The sheet is a route of its own and must not start a second feed subscription (letting go of it would let go of the
 * posts under it), so it is handed these.
 */
import { create } from "zustand";

/** Sends the person's words as the new brief; true when your Sylo took them. */
export type SaveBrief = (text: string) => Promise<boolean>;

type FeedBrief = {
  /** What the feed covers now; undefined until your Sylo has said. */
  text: string | undefined;
  /** The person has written it themselves (a brand-new feed still has the starting words). */
  edited: boolean;
  /** Null while nothing can be saved (no feed shown, or no connection that has one). */
  save: SaveBrief | null;
  publish: (brief: { text: string | undefined; edited: boolean; save: SaveBrief | null }) => void;
};

export const useFeedBrief = create<FeedBrief>()((set) => ({ text: undefined, edited: true, save: null, publish: (brief) => set(brief) }));
