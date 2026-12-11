/**
 * How much a fact or a page matters, in the words a person reads it in. The wire's importance is a whole number from 0 to 100 that is
 * mostly a guess until the person sets it, so it is never shown as a measurement: a bar and three plain steps, and a
 * line that says whose word it is. Plain functions, so every word is checked here without a screen.
 */

import { t } from "@lingui/core/macro";
import { atStart } from "../noted/view";

/**
 * The three steps a person taps, on a fact's sheet and on a page alike: the same wire figure, read in thirds. Three words answer "how much
 * does it matter" in one tap and claim no more precision than a guess has; each stands for the middle of its third.
 */
export const IMPORTANCE_STEPS = [
  {
    get label() {
      return t`A little`;
    },
    value: 20,
  },
  {
    get label() {
      return t`Some`;
    },
    value: 50,
  },
  {
    get label() {
      return t`A lot`;
    },
    value: 85,
  },
] as const;

/** Which step a figure falls in: under 35 a little, under 65 some, else a lot. */
export function stepOf(importance: number): number {
  return importance < 35 ? 0 : importance < 65 ? 1 : 2;
}

/** How full the bar is, 0 to 1: a third for each step, so the bar and the word agree. */
export function importanceFill(importance: number): number {
  return (stepOf(importance) + 1) / IMPORTANCE_STEPS.length;
}

export type ImportanceView = {
  /** The step the figure is in, as a word. */
  word: string;
  /** Whose word it is: "Set by you", or the guess your Sylo made. */
  by: string;
  /** The line read aloud for the bar. */
  heard: string;
  step: number;
  fill: number;
};

export function importanceView(importance: number, by: "you" | undefined, name: string, subject: "fact" | "page"): ImportanceView {
  const step = stepOf(importance);
  const word = IMPORTANCE_STEPS[step].label;
  const Name = atStart(name);
  const who = by === "you" ? t`Set by you` : t`${Name}’s guess`;
  const lower = word.toLowerCase();
  const heard = subject === "fact" ? t`How much this fact matters: ${lower}. ${who}.` : t`How much this page matters: ${lower}. ${who}.`;
  return { word, by: who, heard, step, fill: importanceFill(importance) };
}

/** What the one line under a fact's actions says Sensitive does; it is the same whether or not the fact is marked, so an unmarked fact carries no label. */
export const sensitiveLine = (): string => t`Hidden on screen and kept out of anything your Sylo does on its own. Ask, and it can still read it.`;

/** What the sensitive act says it will do. */
export function sensitiveWords(sensitive: boolean): { label: string; hint: string } {
  return sensitive
    ? { label: t`Unmark sensitive`, hint: t`Shows this fact in lists again, and lets it into exports, the feed and pages` }
    : {
        label: t`Mark sensitive`,
        hint: t`Hides this fact on screens and keeps it out of exports, the feed and pages. Your Sylo can still read it when you ask.`,
      };
}
