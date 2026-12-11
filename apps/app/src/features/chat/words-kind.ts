/**
 * What a reply's words are drawn as: a literal line (rule 982), a held call's card, a laid-out reply (a `sylo-ui` block), or words. A message's words are one bubble and are never split; a block
 * (a card, a row of quick replies) is never inside it but stands under it as its own card (`bubblesOf`). Only a trusted thread
 * (./thread-scope `trusted`: your own Sylo's chat) has the first three. The words of a thread that is not trusted (a coding session's, written on a
 * computer by a model that read whatever it read) stay words whatever they look like: a block there would be a button that sends words as the person's
 * own in their chat, fills the composer or opens a page, and a held call's card would ask the person to approve what no one of theirs held.
 */
import { type HeldLine, heldLineOf, literalText } from "@sylo/protocol/client/frames";

import { mayHoldTable } from "../../fx/markdown";
import { hasUiBlock, type MessagePart, messageParts, readableWords } from "./ui/blocks";

export type WordsKind = {
  literal: string | undefined;
  held: HeldLine | undefined;
  laidOut: boolean;
};

export function wordsKind(body: string, textDone: boolean, trusted: boolean): WordsKind {
  if (!trusted) {
    return { literal: undefined, held: undefined, laidOut: false };
  }
  const literal = textDone ? literalText(body) : undefined;
  return {
    literal,
    held: literal !== undefined ? heldLineOf(literal) : undefined,
    laidOut: literal === undefined && hasUiBlock(body),
  };
}

/**
 * What the bubble of a reply's words draws, decided on the words and nothing else: nothing (an old held call's line), a literal line's characters in one bubble,
 * or the parts. A reply with no block is one part, as written; one that lays something out is its words (the one bubble) and each block (a card under it, outside
 * the bubble). Never one bubble per paragraph, rule, heading, list, code block, table or block: a message's words are one bubble, whatever their Markdown.
 */
export type Drawn =
  | { readonly kind: "nothing" }
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "parts"; readonly parts: readonly MessagePart[] };

export function drawn({
  body,
  literal,
  held,
  laidOut,
  streaming,
}: {
  body: string;
  literal: string | undefined;
  held: HeldLine | undefined;
  laidOut: boolean;
  streaming: boolean;
}): Drawn {
  if (held !== undefined) {
    return { kind: "nothing" };
  }
  if (literal !== undefined) {
    return { kind: "literal", text: literal };
  }
  // a reply with no block is one part, as written (a line that may still open a block's fence is held back while it streams)
  return { kind: "parts", parts: laidOut ? messageParts(body, streaming) : [{ kind: "text", text: readableWords(body, streaming) }] };
}

/**
 * A message of blocks and no words (a row of quick replies is one): its blocks stand on the thread with no bubble round them, as each block's own
 * surface is the face, and a bubble round chips alone is a grey slab with nothing to say.
 */
export function blocksOnly(what: Drawn): boolean {
  return what.kind === "parts" && what.parts.length > 0 && what.parts.every((part) => part.kind === "ui");
}

/** How many bubbles a message draws: one, whatever it holds (its blocks stand outside it), and none for an old held call's line or blocks with no words. */
export function bubblesOf(what: Drawn): 0 | 1 {
  return what.kind === "nothing" || blocksOnly(what) ? 0 : 1;
}

/**
 * Whether the bubble spans the column: a message with a Markdown table or a `sylo-ui` block, so that it has a width to share or scroll in (a table or a tile
 * grows from a zero basis in a bubble sized to its words: fx/markdown.ts `mayHoldTable`). Any other message keeps the bubble's usual cap.
 */
export function wideBubble(body: string, laidOut: boolean): boolean {
  return laidOut || mayHoldTable(body);
}
