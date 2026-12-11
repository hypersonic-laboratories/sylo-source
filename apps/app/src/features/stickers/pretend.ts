/**
 * The pretend sticker book: what a book your Sylo keeps looks like, for the sample-data build and the dev states, until the live source
 * (the `stickers` frame, client protocol 1.19) lands. It pretends to be the pod: it offers what a pod with today's features would (Gmail
 * as its one provider, mail sent through an approval, a Mac's hands, the autonomy control; no purchase, calendar, wallet or Outlook), and
 * earns stickers in the look the person had then. Nothing here reaches a signed-in book; a build that isn't a dev one never reads it.
 *
 *   /sylo?section=stickers&state=empty   nothing earned: every offered sticker's silhouette and the one line
 *   /sylo?section=stickers&state=some    eleven earned over two weeks, five of them since retired, two in the fox the person later chose
 *   /sylo?section=stickers&state=all     every sticker this build shows, earned
 *   /sylo?section=stickers&state=new     some, and two earned today that no device has celebrated or the book opened (the dots)
 *
 * The sample-data build opens on `some`. A dev state also sets which stickers the book has opened on this device (./book-seen.ts).
 * `pretendEarn` awards as the pod would, unseen (the guide's `&intro=1` earns onboarding's stickers as its tasks are done).
 */
import { STICKERS, type StickerSource } from "@sylo/protocol/client/stickers";
import { create } from "zustand";

import type { Species } from "@/presence/store";

import type { EarnedSticker, StickersBook, StickersSource } from "./source";

export type PretendState = "empty" | "some" | "all" | "new";
export const PRETEND_STATES: readonly PretendState[] = ["empty", "some", "all", "new"];

/** What the pretend pod has: the features today's pod has. */
const HAS = { providers: ["gmail"], actions: ["send"], hosts: true, autonomy: true, wallet: false } as const;

/** Whether the pretend pod offers a sticker of `source`. */
export function pretendOffers(source: StickerSource): boolean {
  if (source === "always") return true;
  if (source === "hosts") return HAS.hosts;
  if (source === "autonomy") return HAS.autonomy;
  if (source === "wallet") return HAS.wallet;
  if (source.startsWith("provider:")) return (HAS.providers as readonly string[]).includes(source.slice("provider:".length));
  if (source.startsWith("providers:")) return HAS.providers.length >= Number(source.slice("providers:".length));
  if (source.startsWith("action:")) return (HAS.actions as readonly string[]).includes(source.slice("action:".length));
  return false;
}

/** The ids the pretend pod offers, in catalog order. */
export const PRETEND_OFFERED: readonly string[] = STICKERS.filter((each) => pretendOffers(each.source)).map((each) => each.id);

const DAY = 86_400_000;

/**
 * Eleven stickers over two weeks: six still awarded, and five that were earned before they were retired (a person's book keeps those in
 * its shelves as they were): [id, days ago, the look then].
 */
const SOME: readonly (readonly [string, number, Species])[] = [
  ["hello-named", 13, "hedgehog"],
  ["hello-kept-words", 13, "hedgehog"],
  ["hello-connected", 13, "hedgehog"],
  ["hello-imported", 13, "hedgehog"],
  ["mem-noted", 13, "hedgehog"],
  ["hello-first-words", 13, "hedgehog"],
  ["day-looked-up", 12, "hedgehog"],
  ["beat-three", 11, "hedgehog"],
  ["day-sent", 9, "hedgehog"],
  ["mem-page-one", 6, "fox"],
  ["sec-night-owl", 5, "fox"],
];

/** Earned today, not yet celebrated anywhere (`state=new`). */
const TODAY: readonly string[] = ["day-routine", "day-done"];

/**
 * The pretend book for `state` at `now`. `shown` is whether this build shows a sticker (so `all` earns only what the book can show).
 * Returns the book and which earned ids the book has already opened on this device.
 */
export function pretendBook(state: PretendState, now: number, shown: (id: string) => boolean): { book: StickersBook; opened: string[] } {
  const at = (daysAgo: number, i: number) => now - daysAgo * DAY + i * 60_000;
  const entry = (id: string, daysAgo: number, species: Species, i: number, seen = true): EarnedSticker => ({ id, at: at(daysAgo, i), seen, species });
  let earned: EarnedSticker[] = [];
  if (state === "some" || state === "new") earned = SOME.map(([id, ago, species], i) => entry(id, ago, species, i));
  if (state === "new") earned = [...earned, ...TODAY.map((id, i) => entry(id, 0, "fox", -60 + i, false))];
  if (state === "all") {
    const ids = PRETEND_OFFERED.filter(shown);
    earned = ids.map((id, i) => entry(id, ids.length - i, i < ids.length / 2 ? "hedgehog" : "fox", i));
  }
  const opened = earned.filter((each) => !TODAY.includes(each.id) || state !== "new").map((each) => each.id);
  return { book: { ready: true, earned, offered: PRETEND_OFFERED, introduced: state !== "empty" }, opened };
}

type Pretend = { active: boolean; book: StickersBook };

/** A book that hasn't arrived (what the pretend source reads until a state is loaded, outside the sample-data build). */
const NOTHING: StickersBook = Object.freeze({ ready: false, earned: Object.freeze([]), offered: Object.freeze([]), introduced: false });

const usePretend = create<Pretend>()(() => ({ active: false, book: NOTHING }));

/** Load a pretend state: the source reads it from now on. Returns which earned ids count as opened on this device. */
export function loadPretend(state: PretendState, shown: (id: string) => boolean, now = Date.now()): string[] {
  const { book, opened } = pretendBook(state, now, shown);
  usePretend.setState({ active: true, book });
  return opened;
}

/** The pretend pod awards these, unseen, in the look `species` (one already earned stays as it was: never twice). */
export function pretendEarn(ids: readonly string[], species: Species, now = Date.now()): void {
  usePretend.setState((s) => {
    const have = new Set(s.book.earned.map((each) => each.id));
    const fresh = ids.filter((id) => !have.has(id)).map((id, i): EarnedSticker => ({ id, at: now + i, seen: false, species }));
    return fresh.length === 0 ? s : { active: true, book: { ...s.book, ready: true, earned: [...s.book.earned, ...fresh] } };
  });
}

/** The pretend source: a book only once a state is loaded (the sample-data build loads `some` as it starts). */
export const pretendSource: StickersSource = {
  read: () => {
    const s = usePretend.getState();
    return s.active ? s.book : NOTHING;
  },
  subscribe: (onChange) => usePretend.subscribe(onChange),
  markSeen: (ids, introduced) =>
    usePretend.setState((s) => ({
      book: {
        ...s.book,
        earned: s.book.earned.map((each) => (ids.includes(each.id) && !each.seen ? { ...each, seen: true } : each)),
        introduced: s.book.introduced || !!introduced,
      },
    })),
};
