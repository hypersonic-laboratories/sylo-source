// The brief call's size, measured as the prompt prefix is (`pnpm prompt:measure`): typical and at its largest. It is one background call after the
// notes change, outside any turn: the fixed instruction, the facts it is shown, and the most it may answer.
import { estimateTokens } from "@sylo/protocol/tokens";
import { COMPOSE_MAX_NOTES, COMPOSE_MAX_TOKENS, COMPOSE_NOTE_POINTS, type ComposeFact, composeRequest } from "./brief-compose.ts";
import { TEMPLATE_TOKENS } from "./prompt-measure.ts";

/** One call's size in estimated tokens: what it sends (the chat template, the instruction and the facts) and the most it may answer. */
export interface ComposeCallMeasure {
  readonly template: number;
  readonly instruction: number;
  readonly data: number;
  readonly sent: number;
  readonly answer: number;
}

function measured(facts: readonly ComposeFact[]): ComposeCallMeasure {
  const { system, user } = composeRequest(facts, 750, 20);
  const instruction = estimateTokens(system);
  const data = estimateTokens(user);
  return { template: TEMPLATE_TOKENS, instruction, data, sent: TEMPLATE_TOKENS + instruction + data, answer: COMPOSE_MAX_TOKENS };
}

function fact(id: number, text: string): ComposeFact {
  return { id, version: 1, wordsAt: 0, text, about: ["Ana Souza"], daysAgo: 400, importance: 80 };
}

/** A typical call: twenty facts of a dozen plain words. */
export function typicalComposeCall(): ComposeCallMeasure {
  return measured(Array.from({ length: 20 }, (_, at) => fact(at + 1, "Sister Mara's birthday is on 14 November and she wants a ceramic mug")));
}

/** The largest call there can be: the most facts, each at its clip of the heaviest code points. */
export function largestComposeCall(): ComposeCallMeasure {
  return measured(Array.from({ length: COMPOSE_MAX_NOTES }, (_, at) => fact(at + 1, "\u{1F600}".repeat(COMPOSE_NOTE_POINTS))));
}

/** The brief call's size by part, typical and at its largest, as the prefix measure writes its own. */
export function formatComposeMeasures(typical: ComposeCallMeasure, largest: ComposeCallMeasure): string[] {
  const row = (name: string, a: number | string, b: number | string): string => `${name.padEnd(14)}${String(a).padStart(12)}${String(b).padStart(10)}`;
  return [
    `Writing the brief from the notes, one call after the notes change, up to ${COMPOSE_MAX_NOTES} facts read, estimated tokens (its own prompt, no tools)`,
    row("part", "typical", "largest"),
    row("template", typical.template, largest.template),
    row("instruction", typical.instruction, largest.instruction),
    row("data", typical.data, largest.data),
    row("sent", typical.sent, largest.sent),
    row("answer, most", typical.answer, largest.answer),
  ];
}
