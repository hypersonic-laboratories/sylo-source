/**
 * Where the sticker book gets what it shows (the stickers design, "Storage and awarding" and "The wire"): one interface, the book your
 * Sylo keeps as it reaches this device. Your Sylo awards; a device only shows. A signed-in build reads the live source (./live.ts: the
 * `stickers` frame on the chat's connection, client protocol 1.19), which is a book that hasn't arrived (`ready: false`) until the first
 * frame lands, and stays so with a Sylo older than the book; the sample-data build and the dev states read the pretend source (./pretend.ts).
 *
 *   const book = useStickers();           // { ready, earned, offered, introduced }
 *   stickersSource().markSeen(["hello-connected"]);
 *
 * - `earned`: every sticker your Sylo awarded, in the order earned, each with when, whether a device has celebrated it (`seen`), whether it
 *   was awarded quietly (`quiet`: true before the feature arrived, shown as one summary card), and the look the person had then
 *   (`species`, and `bot` should the bots ever be offered), kept as history: a sticker is drawn in the current look (./art/look.ts).
 *   An id this app's catalog doesn't know (a newer catalog's) is kept and shown as a newer sticker, never dropped.
 * - `offered`: the ids whose feature your Sylo has. A locked sticker is drawn only from this list, never straight from the catalog, so a
 *   dormant sticker (a purchase, a calendar, a wallet card, Outlook) never shows a silhouette that promises a feature that isn't there.
 * - `introduced`: whether the book has been introduced to the person (the first celebration in the guide, or after onboarding).
 *
 * Ids are content (they say what the person did): nothing here logs them, and no URL carries a secret one.
 */
import { useSyncExternalStore } from "react";

import type { ShapeId } from "@/presence/plush/shapes";
import type { Species } from "@/presence/store";

import { readsPretend, startPretendOnce } from "./build";
import { liveStickers } from "./live-link";
import { pretendSource } from "./pretend";

/** One sticker your Sylo awarded. */
export type EarnedSticker = {
  readonly id: string;
  /** When it was earned (ms). */
  readonly at: number;
  /** A device has celebrated it (the pod's mark: every device then drops it from its queue). */
  readonly seen: boolean;
  /** Awarded quietly (true before the book could say so): summed up in one card, never one pop each. */
  readonly quiet?: boolean;
  /** The creature the person had when they earned it: the sticker is drawn in it. */
  readonly species: Species;
  /** The shape bot, should the person have had one then (the bots aren't offered yet). */
  readonly bot?: ShapeId;
};

/** The book as this device has it. */
export type StickersBook = {
  /** False until your Sylo's book has reached this device: nothing is shown as earned or locked before then. */
  readonly ready: boolean;
  readonly earned: readonly EarnedSticker[];
  readonly offered: readonly string[];
  readonly introduced: boolean;
};

/** What a stickers source provides: the book, a way to hear it change, and the one thing a device tells your Sylo about it. */
export interface StickersSource {
  /** The book now: the same object until it changes (React reads it through useSyncExternalStore). */
  read(): StickersBook;
  /** Calls `onChange` whenever the book changes; returns the way to stop. */
  subscribe(onChange: () => void): () => void;
  /** These earned stickers have been celebrated on this device (and, with `introduced`, the book has been introduced). */
  markSeen(ids: readonly string[], introduced?: boolean): void;
}

/** A book that hasn't reached this device: nothing earned, nothing offered. */
export const NOT_YET: StickersBook = Object.freeze({ ready: false, earned: Object.freeze([]), offered: Object.freeze([]), introduced: false });

/**
 * The source this build reads: the pretend one (./pretend.ts) in the sample-data build, and in a dev build once a dev state asks for one
 * (`/sylo?section=stickers&state=some`); the live one (./live-link.ts) everywhere else.
 */
export function stickersSource(): StickersSource {
  if (readsPretend()) {
    startPretendOnce();
    return pretendSource;
  }
  return liveStickers;
}

/** Hears both sources: a dev state that loads while a screen is up switches what it reads, and the screen hears that too. */
function subscribeBoth(onChange: () => void): () => void {
  const stops = [pretendSource.subscribe(onChange), liveStickers.subscribe(onChange)];
  return () => {
    for (const stop of stops) stop();
  };
}

const readNow = (): StickersBook => stickersSource().read();

/**
 * The book this build reads, whichever source that is at the moment (a dev state can switch it while the app runs): what the celebration
 * follows (./celebrate/follow), so a kept card is told to the source its sticker came from.
 */
export const thisBuildsStickers: StickersSource = {
  read: readNow,
  subscribe: subscribeBoth,
  markSeen: (ids, introduced) => stickersSource().markSeen(ids, introduced),
};

/** The book, as a hook: re-renders when it changes. */
export function useStickers(): StickersBook {
  return useSyncExternalStore(subscribeBoth, readNow, readNow);
}
