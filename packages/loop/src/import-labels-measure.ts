// The filing call's size, measured as the prompt prefix is (`pnpm prompt:measure`): typical and at its largest. Apart from the filing itself,
// so the Worker's bundle carries none of it. Both carry the person's own name, as a call does once they said what they'd like to be called:
// its one line of instruction and its block of data are in the sizes, so a call for a person with no name held is smaller by those.
import { MAX_PERSON_NAME } from "@sylo/protocol/client/frames";
import { estimateTokens } from "@sylo/protocol/tokens";
import { LABEL_CHUNK_LINES, LABEL_CHUNK_TEXT, LABEL_MAX_TOKENS, labelRequest, MAX_LABEL_NAMES } from "./import-labels.ts";
import { TEMPLATE_TOKENS } from "./prompt-measure.ts";
import { MAX_SUBJECT_NAME, type NoteSubject } from "./store.ts";

/** One call's size in estimated tokens: what it sends (the chat template, the instruction and the data) and the most it may answer. */
export interface LabelCallMeasure {
  readonly template: number;
  readonly instruction: number;
  readonly data: number;
  readonly sent: number;
  readonly answer: number;
}

/** The size of a call for `lines` and `inUse`, and the person's name when held, in estimated tokens. */
export function measureLabelCall(lines: readonly string[], inUse: readonly NoteSubject[], personName?: string): LabelCallMeasure {
  const { system, user } = labelRequest(lines, inUse, personName);
  const instruction = estimateTokens(system);
  const data = estimateTokens(user);
  return { template: TEMPLATE_TOKENS, instruction, data, sent: TEMPLATE_TOKENS + instruction + data, answer: LABEL_MAX_TOKENS };
}

/** A typical call: a full chunk of lines of plain prose, twenty names in use, and the person's first name. */
export function typicalLabelCall(): LabelCallMeasure {
  const line = "Ana Souza is my sister; she lives in Lisbon and works at Lumen";
  const names = Array.from({ length: 20 }, (_, at) => ({ name: `Person ${String.fromCharCode(65 + at)}`, kind: "person" as const }));
  return measureLabelCall(
    Array.from({ length: LABEL_CHUNK_LINES }, () => line),
    names,
    "Maya",
  );
}

/**
 * The largest call there can be: a chunk at its most code points, each a character that weighs the most a code point can (four bytes),
 * every name in use at the longest a name can be, in the same, and the person's name too.
 */
export function largestLabelCall(): LabelCallMeasure {
  const heaviest = "\u{1F600}";
  const line = heaviest.repeat(LABEL_CHUNK_TEXT / LABEL_CHUNK_LINES);
  const names = Array.from({ length: MAX_LABEL_NAMES }, () => ({ name: heaviest.repeat(MAX_SUBJECT_NAME), kind: "concept" as const }));
  return measureLabelCall(
    Array.from({ length: LABEL_CHUNK_LINES }, () => line),
    names,
    heaviest.repeat(MAX_PERSON_NAME),
  );
}

/** The filing call's size by part, typical and at its largest, as the prefix measure writes its own. */
export function formatLabelMeasures(typical: LabelCallMeasure, largest: LabelCallMeasure): string[] {
  const row = (name: string, a: number | string, b: number | string): string => `${name.padEnd(14)}${String(a).padStart(12)}${String(b).padStart(10)}`;
  return [
    `Filing an import, one call per ${LABEL_CHUNK_LINES} lines or ${LABEL_CHUNK_TEXT} code points, estimated tokens (its own prompt, no tools)`,
    row("part", "typical", "largest"),
    row("template", typical.template, largest.template),
    row("instruction", typical.instruction, largest.instruction),
    row("data", typical.data, largest.data),
    row("sent", typical.sent, largest.sent),
    row("answer, most", typical.answer, largest.answer),
  ];
}
