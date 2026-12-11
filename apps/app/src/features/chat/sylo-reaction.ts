// Your Sylo's reaction to one of your messages, in words: what a screen reader hears on your bubble and when one lands (the chip is
// ./reactions.tsx). And the sample chat's pretend Sylo, which reacts to a short message in place of a reply, so it shows without a live one.
//
//   syloReacted("Sylo", "❤️")                                              // "Sylo reacted ❤️"
//   yourBubbleLabel({ name: "Sylo", body: "Thanks", reaction: "❤️" })      // "You: Thanks. Sylo reacted ❤️"
//   sampleReaction("ok thanks!")                                           // "❤️"

import { t } from "@lingui/core/macro";
import { readReferenceQuote, referenceAbout } from "./reference";

/** Your Sylo's reaction as it's said: read with your bubble, and told when it lands on your latest message. */
export function syloReacted(name: string, emoji: string): string {
  return `${name} reacted ${emoji}`;
}

/** One of your bubbles as a screen reader says it: the words you answered, your own, that it wasn't sent or what became of it, and your Sylo's reaction to it. */
export function yourBubbleLabel({
  name,
  body,
  quote,
  notSent = false,
  receipt,
  reaction,
}: {
  name: string;
  body: string;
  quote?: string | null;
  notSent?: boolean;
  /** The word under it, "Sent", "Delivered" or "Read" (./message-words.ts). */
  receipt?: string;
  /** Your Sylo's reaction, as an emoji. */
  reaction?: string;
}): string {
  const about = quote ? readReferenceQuote(quote) : null;
  const said = about
    ? t`You, ${{ about: referenceAbout(about.kind).toLowerCase() }} “${{ label: about.label }}”: ${body}`
    : quote
      ? t`You, replying to ${name} “${quote}”: ${body}`
      : t`You: ${body}`;
  const after = [notSent ? t`Not sent` : null, receipt ?? null, reaction ? syloReacted(name, reaction) : null].filter((part) => part !== null);
  if (after.length === 0) return said;
  // words that end their own sentence need no full stop after them
  return `${said}${/[.!?…]$/.test(said) ? " " : ". "}${after.join(". ")}`;
}

/** The most words the sample chat's Sylo answers with a reaction alone: a longer message wants words back. */
const SHORT = 4;

/**
 * The sample chat's Sylo: the reaction it puts on a short message of yours in place of a reply (thanks: a heart; a laugh: a laugh; an
 * "ok" or "sounds good": a thumbs-up), or null for one it answers in words. Not every message: a reaction that always came would mean nothing.
 */
export function sampleReaction(text: string): string | null {
  const said = text
    .trim()
    .toLowerCase()
    .replace(/[\s.!…]+$/, "");
  if (said.includes("?") || said.split(/\s+/).length > SHORT) return null;
  if (/^(thanks|thank you|thx|ty)\b/.test(said) || /\b(thanks|thank you)$/.test(said)) return "❤️";
  if (/^(ha(ha)+|lol|lmao)\b/.test(said)) return "😂";
  if (/^(ok|okay|got it|sounds good|perfect|great|nice|cool|will do)$/.test(said)) return "👍";
  return null;
}
