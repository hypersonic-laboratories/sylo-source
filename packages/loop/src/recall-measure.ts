// What recall adds to a message, measured as the prompt prefix is (`pnpm prompt:measure`): typical and at its largest. It comes after the history, on the
// person's message, so it is outside the cached prefix and the prefix limit; its own cap is `RECALL_MAX_TOKENS`.
import { estimateTokens } from "@sylo/protocol/tokens";
import {
  MESSAGE_PEOPLE,
  RECALL_MAX_NOTES,
  RECALL_MAX_TOKENS,
  RECALL_NOTE_POINTS,
  type Recalled,
  renderRecall,
  SENSITIVE_FOOD,
  SENSITIVE_LINE,
} from "./recall.ts";

/** A block's size in estimated tokens: how many notes it holds and what they come to with the header. */
export interface RecallMeasure {
  readonly notes: number;
  readonly tokens: number;
}

function measured(found: readonly Recalled[]): RecallMeasure {
  const block = renderRecall(found);
  return { notes: block?.count ?? 0, tokens: block === undefined ? 0 : estimateTokens(block.text) };
}

/** A typical block: two plain notes of a dozen words each. */
export function typicalRecall(): RecallMeasure {
  const text = "Sister Mara's birthday is on 14 November and she wants a ceramic mug";
  return measured([1, 2].map((id) => ({ id, text, about: [], daysAgo: 12 })));
}

/** The largest block there can be: the most notes, each at its clip of plain English words, as old as a note can be; it stops at the cap. */
export function largestRecall(): RecallMeasure {
  const prose = "The ceramic orchid pots she wants for her sixtieth are from the little shop by the old harbour in Porto. ";
  const text = prose.repeat(Math.ceil(RECALL_NOTE_POINTS / prose.length)).slice(0, RECALL_NOTE_POINTS);
  return measured(Array.from({ length: RECALL_MAX_NOTES }, (_, id) => ({ id, text, about: [], daysAgo: 36_500 })));
}

/** The block's size, typical and at its largest, as the prefix measure writes its own. */
export function formatRecallMeasures(typical: RecallMeasure, largest: RecallMeasure): string[] {
  const row = (name: string, a: number | string, b: number | string): string => `${name.padEnd(14)}${String(a).padStart(12)}${String(b).padStart(10)}`;
  return [
    `Recalling notes after a message, estimated tokens (after the history, outside the cached prefix; at most ${RECALL_MAX_NOTES} notes and ${RECALL_MAX_TOKENS} tokens)`,
    row("part", "typical", "largest"),
    row("notes", typical.notes, largest.notes),
    row("block", typical.tokens, largest.tokens),
  ];
}

/**
 * What the people a message names add after it, beside the 400 of the rest (`MESSAGE_PEOPLE`): typical, one person named by who they are with no note of
 * their own ("Hana (wife)"); at its largest, two people with their lines at the clip, which stops at its cap. And what the line about sensitive notes
 * costs, with the words a message about food adds to it.
 */
export function messagePeopleMeasures(): { readonly typical: number; readonly largest: number; readonly sensitive: number; readonly food: number } {
  const prose = "Mara wants the window seat and gets carsick on the back row of a coach, so book her a seat at the front. ";
  const text = prose.repeat(Math.ceil(RECALL_NOTE_POINTS / prose.length)).slice(0, RECALL_NOTE_POINTS);
  const lines = (from: number): Recalled[] => Array.from({ length: MESSAGE_PEOPLE.lines }, (_, at) => ({ id: from + at, text, about: [], daysAgo: 36_500 }));
  const size = (groups: { readonly name: string; readonly relation?: string; readonly found: readonly Recalled[] }[]): number =>
    estimateTokens(renderRecall([], { named: { groups, tokens: MESSAGE_PEOPLE.tokens, message: true } })?.text ?? "");
  return {
    typical: size([{ name: "Hana", relation: "wife", found: [] }]),
    largest: size([
      { name: "Mara Okafor-Lindqvist", relation: "sister", found: lines(1) },
      { name: "Theo Okafor-Lindqvist", relation: "brother", found: lines(10) },
    ]),
    sensitive: estimateTokens(SENSITIVE_LINE),
    food: estimateTokens(`${SENSITIVE_LINE} ${SENSITIVE_FOOD}`),
  };
}

/** Those sizes, as the prefix measure writes its own. */
export function formatMessagePeopleMeasures(measures = messagePeopleMeasures()): string[] {
  const row = (name: string, a: number | string, b: number | string): string => `${name.padEnd(14)}${String(a).padStart(12)}${String(b).padStart(10)}`;
  return [
    `The people a message names, estimated tokens (after the message, beside the block above; at most ${MESSAGE_PEOPLE.people} people, ${MESSAGE_PEOPLE.lines} lines each, ${MESSAGE_PEOPLE.tokens} tokens)`,
    row("part", "typical", "largest"),
    row("people", measures.typical, measures.largest),
    row("sensitive", measures.sensitive, measures.food),
  ];
}
