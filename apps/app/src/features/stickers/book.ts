/**
 * The sticker book, as data (the stickers design, "The sticker book" and "A sticker (detail)"): what Your Sylo's Stickers section and a
 * sticker's sheet show, from the book your Sylo keeps (./source.ts). Pure, so it is tested (book.test.ts); StickersTab.tsx and
 * StickerSheet.tsx draw from it.
 *
 *   14 of 28                                   ← collected of what is shown (earned, plus the locked and secret ones your Sylo offers)
 *   Hello                              4 of 6
 *   [◉] [◉] [◉] [◉] [◌] [◌]                    ← one row per pack: earned in the order earned, then locked in catalog order
 *   Secret                         1 · 5 more
 *   [★] [?] [?] [?] [?] [?]                    ← then the secret slots
 *
 * - Locked stickers come only from your Sylo's `offered` list, never straight from the catalog: a dormant sticker (its feature not built)
 *   stays invisible, and its locked line, true only because it is never offered, is never read. This build also hides a locked sticker
 *   whose feature it hides (release.ts: the connectors, the autonomy control, the wallet, computer use).
 * - An earned sticker always shows, whatever is offered, retired ones too (a sticker once earned stays, in its own shelf, as it was), and
 *   is drawn in the person's current look (art/look.ts), whichever one it was earned in. A retired sticker is never shown as a locked one,
 *   whatever an older Sylo still offers. An id the catalog doesn't know (a newer catalog's) shows on its own shelf at the end, as a newer sticker.
 * - A secret sticker shows as a "?" slot until earned; the slots carry no id (a slot's key is its place), so nothing on screen, in the
 *   tree or in a URL says which secret is left.
 * - The blue dot is this device's: an earned sticker not yet opened in the book here (./book-seen.ts). The pod's `seen` is the
 *   celebration's alone; nothing in Chat's header shows it (the bust's dot went: a small sticker waits for the next card, so it stayed for days).
 */
import { t } from "@lingui/core/macro";
import {
  EVERY_STICKER,
  isRetired,
  STICKERS,
  type Sticker,
  type StickerPack,
  type StickerSource,
  stickerFor,
  stickerPacks,
} from "@sylo/protocol/client/stickers";
import { i18n } from "@/i18n";

import { BOOK_WORDS, type GoId, guideFor, PACK_NAMES, type StickerState, wordsFor } from "../../core/stickers/words";
import { stickerTilt } from "./art/model";
import type { EarnedSticker, StickersBook } from "./source";

/** What this build has of the features a sticker's source names (release.ts), for the locked ones it shows. */
export type BuildHas = {
  /** Settings' Connectors: connecting accounts. */
  readonly connectors: boolean;
  /** The autonomy control (onboarding's step, or Settings → Autonomy). */
  readonly autonomy: boolean;
  /** The wallet's cards. */
  readonly wallet: boolean;
  /** Computer use: a Mac's hands. */
  readonly computerUse: boolean;
};

/** Whether this build shows a locked sticker of source `source` (an earned one always shows). */
export function buildShows(source: StickerSource, has: BuildHas): boolean {
  if (source === "always") return true;
  if (source === "autonomy") return has.autonomy;
  if (source === "wallet") return has.wallet;
  if (source === "hosts") return has.computerUse;
  if (source.startsWith("provider:") || source.startsWith("providers:")) return has.connectors;
  return true; // action:<kind>: your Sylo offers it only once a command carries it out
}

/** One place on a shelf. */
export type Slot = {
  /** React's key: the id, or the place for a secret slot (which carries no id). */
  readonly key: string;
  /** The sticker's id; a secret slot's is `"secret"` (its sheet says only "Keep going"). */
  readonly id: string;
  readonly state: StickerState;
  /** The seeded lean it sits at on the page (earned only; 0 otherwise). */
  readonly tilt: number;
  /** Earned and not yet opened in the book on this device. */
  readonly dot: boolean;
  /** What a screen reader says: "Plugged in, sticker, earned October 14", "Sent!, locked: I send your first email", "Secret sticker". */
  readonly label: string;
};

/** One pack's row. */
export type Shelf = {
  /** The pack, or `"newer"` for ids this app doesn't know. */
  readonly pack: StickerPack | "newer";
  readonly name: string;
  /** "4 of 6"; the secret shelf "6 secret", "1 · 5 more", or "6 of 6" once every one is found. */
  readonly count: string;
  readonly slots: readonly Slot[];
};

/** The whole book. */
export type BookView = {
  readonly collected: number;
  readonly total: number;
  /** "14 of 28". */
  readonly line: string;
  readonly shelves: readonly Shelf[];
  /**
   * Nothing earned yet in a book that has arrived: the silhouettes and one line (BOOK_WORDS.empty). Never before the book arrives: the
   * line would say nothing was done together, which this device can't know.
   */
  readonly empty: boolean;
};

/** The id a secret slot opens: its sheet says nothing of which sticker is left. */
export const SECRET_SLOT = "secret";

/** The id a secret slot is drawn as: any secret sticker's (the art of a secret slot is the pack's dashed star and "?", the same for all). */
export const SECRET_ART = EVERY_STICKER.find((each) => each.secret)?.id ?? SECRET_SLOT;

/** The id to draw for a sticker shown as `id` in `state`. */
export function artIdFor(id: string, state: StickerState): string {
  return state === "secret" ? SECRET_ART : id;
}

/** "October 14": a date in the person's own day (what a screen reader says on the book). */
export function dayOf(at: number): string {
  const when = new Date(at);
  // a time that is no date (a dev trigger's) is said as nothing, as a missing date is
  return Number.isNaN(when.getTime()) ? "" : i18n.date(when, { month: "long", day: "numeric" });
}

/** "October 14, 2026": the date a sticker's sheet says it was earned. */
export function dateOf(at: number): string {
  const when = new Date(at);
  return Number.isNaN(when.getTime()) ? "" : i18n.date(when, { month: "long", day: "numeric", year: "numeric" });
}

/** A line without its full stop, to sit inside a spoken label. */
const bare = (line: string) => line.replace(/\.$/, "");

/** What a screen reader says for a sticker in the book. */
export function slotLabel(id: string, state: StickerState, at?: number): string {
  if (state === "secret") return wordsFor(id, "secret").name;
  const { name, line } = wordsFor(id, state);
  if (state === "earned") {
    if (at === undefined) return t`${name}, sticker`;
    const day = dayOf(at);
    return t`${name}, sticker, earned ${day}`;
  }
  const how = bare(guideFor(id)?.how ?? line);
  return t`${name}, locked: ${how}`;
}

/**
 * What this device has opened in the book, with the ids a book arriving says were opened already: the device's own first, as they were,
 * then the rest. The sample-data build opens on a pretend book whose stickers were all looked through (./build.ts startPretendOnce); a
 * device that had never opened it dotted every one. A sticker earned since, which no list names, keeps its dot.
 */
export function openedWith(device: readonly string[], opened: readonly string[]): string[] {
  const have = new Set(device);
  return [...device, ...opened.filter((id) => !have.has(id))];
}

/** The book your Sylo keeps, as the Stickers section shows it on this device. */
export function bookView(book: StickersBook, opened: ReadonlySet<string>, has: BuildHas): BookView {
  const earnedById = new Map<string, EarnedSticker>();
  for (const each of book.earned) if (!earnedById.has(each.id)) earnedById.set(each.id, each);
  // earned in the order earned (the pod's order; the same instant keeps it)
  const earned = [...earnedById.values()].sort((a, b) => a.at - b.at);
  const offered = new Set(book.offered);
  const lockedShown = (sticker: Sticker) => offered.has(sticker.id) && !earnedById.has(sticker.id) && buildShows(sticker.source, has);

  const earnedSlot = (entry: EarnedSticker): Slot => ({
    key: entry.id,
    id: entry.id,
    state: "earned",
    tilt: stickerTilt(entry.id),
    dot: !opened.has(entry.id),
    label: slotLabel(entry.id, "earned", entry.at) + (opened.has(entry.id) ? "" : ", new"),
  });

  const shelves: Shelf[] = [];
  for (const pack of stickerPacks) {
    const mine = earned.filter((entry) => stickerFor(entry.id)?.pack === pack).map(earnedSlot);
    // `STICKERS` is what is still awarded, so a retired sticker is never a locked one
    const rest = STICKERS.filter((sticker) => sticker.pack === pack && lockedShown(sticker));
    const waiting: Slot[] = rest.map((sticker, i) =>
      sticker.secret
        ? { key: `${SECRET_SLOT}-${i}`, id: SECRET_SLOT, state: "secret", tilt: 0, dot: false, label: slotLabel(sticker.id, "secret") }
        : { key: sticker.id, id: sticker.id, state: "locked", tilt: 0, dot: false, label: slotLabel(sticker.id, "locked") },
    );
    if (mine.length + waiting.length === 0) continue;
    shelves.push({ pack, name: PACK_NAMES[pack], count: shelfCount(pack, mine.length, waiting.length), slots: [...mine, ...waiting] });
  }
  const newer = earned.filter((entry) => !stickerFor(entry.id)).map(earnedSlot);
  if (newer.length) shelves.push({ pack: "newer", name: BOOK_WORDS.newerShelf, count: `${newer.length}`, slots: newer });

  const collected = earned.length;
  const total = shelves.reduce((sum, shelf) => sum + shelf.slots.length, 0);
  return { collected, total, line: `${collected} of ${total}`, shelves, empty: book.ready && collected === 0 };
}

/** A shelf's count: "4 of 6"; the secret shelf says how many are left without naming them. */
export function shelfCount(pack: StickerPack, earned: number, left: number): string {
  if (pack !== "secret" || left === 0) return `${earned} of ${earned + left}`;
  return earned === 0 ? `${left} secret` : `${earned} · ${left} more`;
}

/** Where a locked sticker's button goes (core/stickers/words.ts): a place in the app, or Chat with the words in the composer. */
export type Go = GoId;

/** What a sticker's sheet shows. */
export type DetailView = {
  readonly id: string;
  readonly state: StickerState;
  readonly name: string;
  /** Earned: how it was earned (past). Locked: what earns it. */
  readonly line: string;
  /** What it brings the person (locked only, where the sticker has a guide). */
  readonly value?: string;
  /** "Earned October 14, 2026" (earned only). */
  readonly when?: string;
  /** The pack's name (none for a secret slot, or a newer sticker). */
  readonly pack?: string;
  /** The one button that takes the person where they can earn it (locked only, where this build has the place). */
  readonly go?: Go;
};

/** The places this build has for the locked stickers' actions. */
export type GoHas = { readonly connectors: boolean; readonly mepedia: boolean; readonly recoveryWords: boolean; readonly feed: boolean };

/**
 * The sheet for `id`: earned (its date, its line, its pack), locked (what earns it, what it brings, and the button), or secret. A
 * sticker the book wouldn't show (dormant, or hidden by this build, or an unknown id not earned) has no sheet: undefined.
 */
export function detailView(id: string, book: StickersBook, has: BuildHas & GoHas): DetailView | undefined {
  const earned = book.earned.find((entry) => entry.id === id);
  const sticker = stickerFor(id);
  if (earned) {
    const { name, line } = wordsFor(id, "earned");
    return {
      id,
      state: "earned",
      name,
      line,
      when: `${BOOK_WORDS.earned} ${dateOf(earned.at)}`,
      pack: sticker ? PACK_NAMES[sticker.pack] : undefined,
    };
  }
  if (id === SECRET_SLOT) {
    const { name, line } = wordsFor(id, "secret");
    return { id, state: "secret", name, line };
  }
  // a retired sticker has no locked sheet, whatever an older Sylo still offers
  if (!sticker || isRetired(id) || !book.offered.includes(id) || !buildShows(sticker.source, has)) return undefined;
  if (sticker.secret) {
    const { name, line } = wordsFor(id, "secret");
    return { id: SECRET_SLOT, state: "secret", name, line };
  }
  const { name, line } = wordsFor(id, "locked");
  const guide = guideFor(id);
  const pack = PACK_NAMES[sticker.pack];
  if (!guide) return { id, state: "locked", name, line, pack };
  return { id, state: "locked", name, line: guide.how, value: guide.value, pack, go: guide.go && reachable(guide.go, has) ? guide.go : undefined };
}

/** Whether this build has the place a button leads to. */
function reachable(go: Go, has: BuildHas & GoHas): boolean {
  switch (go) {
    case "connect":
    case "email":
      return has.connectors;
    case "import":
    case "keeping":
      return has.mepedia;
    case "words":
      return has.recoveryWords;
    case "mac":
      return has.computerUse;
    case "feed":
      return has.feed;
    case "routine":
      return true;
  }
}
