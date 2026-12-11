/**
 * Every word of the nightly tidy's cards on What Sylo keeps. The card's own title and detail come from your Sylo; the rest is here.
 * Plain sentences, and the person's Sylo by its name.
 */

import { t } from "@lingui/core/macro";
import { unnamedSylo } from "@/i18n/words";
import type { DreamCard, DreamsState } from "./source";

export type DreamCardView = {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  /** Under the card: why it stands as it does after a press; absent otherwise. */
  readonly line?: string;
  readonly busy: boolean;
  /** Whether Keep and Drop can be pressed. */
  readonly canAnswer: boolean;
  readonly keep: { readonly label: string; readonly accessibilityLabel: string; readonly hint: string };
  readonly drop: { readonly label: string; readonly accessibilityLabel: string; readonly hint: string };
};

export type DreamsView = {
  readonly title: string;
  readonly cards: readonly DreamCardView[];
  readonly footer: string;
};

export function dreamsView(state: DreamsState, name: string): DreamsView {
  // "your Sylo" while the being has no name of its own, else the name the person gave it
  const who = name === "Sylo" ? unnamedSylo() : name;
  return {
    title: t`While you slept, ${who} tidied your Mepedia`,
    cards: state.cards.map((card) => cardView(card, name)),
    footer: t`Nothing is filed until you keep it.`,
  };
}

function cardView(card: DreamCard, name: string): DreamCardView {
  const line = lineOf(card, name);
  const title = card.title;
  return {
    id: card.id,
    title: card.title,
    detail: card.detail,
    ...(line === undefined ? {} : { line }),
    busy: card.status === "answering",
    canAnswer: card.status !== "answering" && card.status !== "gone",
    keep: { label: t`Keep`, accessibilityLabel: t`Keep: ${title}`, hint: t`Files it in your Mepedia` },
    drop: { label: t`Drop`, accessibilityLabel: t`Drop: ${title}`, hint: t`Files nothing and lets it go` },
  };
}

function lineOf(card: DreamCard, name: string): string | undefined {
  switch (card.status) {
    case "gone":
      return t`This one is no longer open.`;
    case "offline":
      return t`Not connected to ${name}. Try again when it is back.`;
    case "older":
      return t`${name} needs to update before it can do this.`;
    default:
      return undefined;
  }
}

/** What is said aloud when an answer lands. */
export function dreamsSaid(outcome: "kept" | "dropped"): string {
  return outcome === "kept" ? t`Kept. It is filed in your Mepedia.` : t`Dropped. Nothing was filed.`;
}
