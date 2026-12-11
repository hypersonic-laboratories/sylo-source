/**
 * The celebration's timeline and words, as data: when each beat starts, and what the card says. The card (./Celebration) plays it; the
 * numbers and the words are tested here without a screen (./sequence.test.ts).
 *
 *   0 ms     the backdrop dims to 40% over 200 ms
 *   0–350    the sticker rises from below centre, scale 0.3 → 1.08, turning −14° → +4°, on spring `pop`
 *   350      then settles to 1.0 and its seeded tilt on `plush`
 *   250      the backing peels: the folded corner at the top right curls away (300 ms)
 *   350      the visual peak: haptic `success` (once), 28 paper bits burst from behind it with gravity (1.2 s), foil and holo sweep once
 *   450      the words rise 8 pt and fade in: the title, one line (the first card: what stickers are), Keep it and See all
 *   650      as they land, the progress under them fills on `plush`: "Memory pack: 3 of 10" climbing from 2, "14 of 52 collected"
 *   Keep it  the sticker shrinks and flies on `glide` to the target (./targets), which squashes once on `pop`
 * About two seconds; a tap anywhere skips to the end, and once it's there a tap outside the card keeps it. One card is one burst of stickers
 * (./queue), and the next burst waits out a cooldown (./pacing).
 * Reduce Motion: no rise, turn, peel, confetti, sweep or flight; the card crossfades in place (200 ms), the haptic stays, Keep it fades it.
 */
import { plural, t } from "@lingui/core/macro";
import { CELEBRATION_WORDS, earnedSentence, wordsFor } from "../../../core/stickers/words";

import type { BuildHas } from "../book";
import { type CelebrationProgress, celebrationProgress } from "../progress";
import type { StickersBook } from "../source";
import { type Show, showIds } from "./queue";

export const SEQUENCE = {
  /** The shared backdrop (blur and scrim, ui/ModalBackdrop) fades in to this opacity, over `dimMs`: all of it, it carries its own dim. */
  dim: 1,
  dimMs: 200,
  /** Where the sticker rises from: this far below centre (pt), this small, turned this far. */
  riseFrom: { y: 140, scale: 0.3, rotate: -14 },
  /** The rise's peak, on `pop`. */
  risePeak: { scale: 1.08, rotate: 4 },
  /** When it settles (to 1.0 and its seeded tilt, on `plush`). */
  settleAt: 350,
  /** The backing's corner peel. */
  peelAt: 250,
  peelMs: 300,
  /** The visual peak: the haptic, the confetti and the sweep. */
  peakAt: 350,
  confettiMs: 1200,
  confettiCount: 28,
  sweepMs: 700,
  /** The words: they rise this far (pt) as they fade in. */
  wordsAt: 450,
  wordsRise: 8,
  wordsMs: 250,
  /** The progress under the words starts filling (from the count before this card to the count with it). */
  progressAt: 650,
  /** Everything has played (the confetti's last bit has landed). */
  endAt: 1550,
  /** Between one card gone and the next may start, at least (the burst's cooldown, ./pacing, is longer). */
  gap: 400,
  /** Reduce Motion's crossfade, in and out. */
  calmMs: 200,
  /** The words fade as the sticker flies. */
  leaveMs: 150,
} as const;

/** What a card says, and what a screen reader hears as it opens. */
export type CardWords = {
  readonly title: string;
  /** One line under it; empty for the summary (its title says it all). */
  readonly line: string;
  /** On the card that introduces the book: what stickers are and where the rest are; null on every other card. */
  readonly about: string | null;
  /** "+4 more" on a fan; null otherwise. */
  readonly more: string | null;
  readonly announcement: string;
};

/** The first sticker of all: the book's introduction. */
export const firstTitle = () => CELEBRATION_WORDS.first;
export const keepLabel = () => t`Keep it`;
export const seeAllLabel = () => CELEBRATION_WORDS.seeAll;

const moreWords = (count: number) => t`+${count} more`;

/** The words on a card, from each sticker's own (core/stickers/words: the one source the book, the art and the export read too). */
export function cardWords(show: Show): CardWords {
  if (show.kind === "summary") {
    const n = show.stickers.length;
    const title = show.busy
      ? plural(n, { one: "While you were busy, you earned # sticker.", other: "While you were busy, you earned # stickers." })
      : n === 1
        ? t`You've already earned a sticker.`
        : plural(n, { one: "You've already earned # sticker.", other: "You've already earned # stickers." });
    return { title, line: "", about: null, more: null, announcement: title };
  }
  const { name, line } = wordsFor(show.sticker.id, "earned");
  const sentence = earnedSentence(show.sticker.id);
  const more = show.kind === "fan" ? moreWords(show.rest.length) : null;
  const others = show.kind === "fan" ? show.rest.length : 0;
  const told = others > 0 ? t`New sticker: ${sentence} And ${others} more.` : t`New sticker: ${sentence}`;
  if (show.first) {
    const about = CELEBRATION_WORDS.about;
    return { title: firstTitle(), line: sentence, about, more, announcement: `${firstTitle()} ${told} ${about}` };
  }
  return { title: name, line, about: null, more, announcement: told };
}

/**
 * The progress a card shows under its words (../progress.ts): a card of one sticker, its pack and the total; the fan and the summary, the
 * total alone. Undefined before the book has reached this device.
 */
export function cardProgress(show: Show, book: StickersBook, has: BuildHas): CelebrationProgress | undefined {
  return celebrationProgress(book, showIds(show), show.kind === "one" ? show.sticker.id : null, has);
}

/** What a screen reader hears as the card opens: its words, then how far along the collection is. */
export function spokenWith(words: CardWords, progress: CelebrationProgress | undefined): string {
  return progress ? `${words.announcement} ${progress.spoken}` : words.announcement;
}
