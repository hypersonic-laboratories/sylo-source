// What an import is called and how it stands: the one place either is worded (client protocol change `import_forgotten`; docs/architecture/mepedia.md). The
// app's record, Sources row, chat card and live screen, the server's Journal line and Sylo's own message read their title and their state line from here, so
// no two of them can say an import two ways. Pure: it reads a source, its `extraction` and the number of facts the notes hold, and returns words made from
// counts and a fixed origin name. Nothing the person pasted reaches it, and no copy of these words belongs anywhere else.

import type { Extraction, SourceOrigin, SourceState } from "@sylo/protocol/client/frames";
import { type ImportText, importText } from "./import-status-text.ts";

/** How an import came in. */
export type ImportWay = "history" | "file" | "paste";

const ORIGIN_NAMES: Readonly<Record<SourceOrigin, string | undefined>> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  meta: "Meta AI",
  muse: "Muse",
  file: undefined,
  unknown: undefined,
};

/** A history reading (`extraction.history` present) is "history"; origin "file" is "file"; else "paste". A forgotten source keeps its extraction, so its way survives. */
export function importWayOf(source: { readonly from?: SourceOrigin | undefined; readonly extraction?: { readonly history?: unknown } | undefined }): ImportWay {
  if (source.extraction?.history !== undefined) {
    return "history";
  }
  return source.from === "file" ? "file" : "paste";
}

/**
 * What an import is called. history: "Imported your ChatGPT history" (an origin that is unknown or a file: "Imported your history"); file: "Imported from a file";
 * paste: "Imported from ChatGPT" (unknown: "Imported a paste").
 */
export function importTitle(from: SourceOrigin | undefined, way: ImportWay, language?: string): string {
  const origin = from === undefined ? undefined : ORIGIN_NAMES[from];
  const text = importText(language);
  if (way === "history") {
    return text.importedHistory(origin);
  }
  return way === "file" ? text.importedFile : text.importedPaste(origin);
}

/**
 * Where an import stands. The first four are in progress or ended without finishing: no state line, the caller keeps its progress and stop words. The next four
 * are done, by what came of it; `forgotten` is a source the person forgot.
 */
export type ImportPhase =
  | "reading"
  | "paused"
  | "stopped"
  | "failed"
  | "brought" // done, brought > 0
  | "nothing_new" // done, brought 0, every message known and at least one still held by a kept import
  | "in_forgotten" // done, brought 0, every message known and all of them rested on imports since forgotten
  | "none_kept" // done, brought 0, not a repeat, but its reading wrote facts (extraction.facts > 0) that have since gone (removed, replaced, or mid-forget)
  | "already_there" // done, brought 0, not every message known, some facts found were kept already (same > 0)
  | "not_about_you" // done, brought 0, not every message known, its reading found nothing
  | "forgotten"; // the source state is "forgotten"

export interface ImportStatusInput {
  readonly state: SourceState;
  readonly from?: SourceOrigin | undefined;
  /** The wire's, as received (`known`, `knownAt` and `knownGone` included when sent). */
  readonly extraction?: Extraction | undefined;
  /** Facts it brought (`importBrought` over the held notes). Undefined until the notes are held: then no count is ever said. */
  readonly brought?: number | undefined;
  /** Local days, YYYY-MM-DD, in the person's zone, and this year, for "on Nov 8" and "on Nov 8, 2025". */
  readonly knownDay?: string | undefined;
  readonly forgottenDay?: string | undefined;
  readonly thisYear: number;
  /** The language the person set their app to (lab only): the words are said in it. English, as ever, when none. */
  readonly language?: string | undefined;
}

export interface ImportStatus {
  readonly way: ImportWay;
  readonly title: string;
  readonly phase: ImportPhase;
  /** The facts brought, only for the done phases with the notes held. */
  readonly count?: number;
  /** The state line: every done phase (once the notes are held) and forgotten. */
  readonly line?: string;
  /** The second, quiet line, where there is one. */
  readonly quiet?: string;
  /** The small note under Sylo's earlier end message of this import, for a forgotten one only: the message itself is never rewritten. */
  readonly later?: string;
}

/** A local day `YYYY-MM-DD` as "Nov 8", or "Nov 8, 2025" when it is not in `thisYear`. Undefined for anything else. */
export function importDayWords(day: string | undefined, thisYear: number, language?: string): string | undefined {
  return importText(language).day(day, thisYear);
}

/** The line at the head of a forgotten import's record: "Forgotten on Nov 8. Nothing from it is kept." (without the day when it is not known). */
export function importForgottenHeader(forgottenDay: string | undefined, thisYear: number): string {
  const on = importDayWords(forgottenDay, thisYear);
  return `Forgotten${on === undefined ? "" : ` on ${on}`}. Nothing from it is kept.`;
}

function inProgress(extraction: Extraction | undefined): ImportPhase {
  if (extraction === undefined || extraction.state === "reading") {
    return extraction?.history?.phase === "paused" ? "paused" : "reading";
  }
  return extraction.cut === "failed" ? "failed" : "stopped";
}

interface Counts {
  /** The history's messages, the ones an earlier import read, and the ones of those that were in an import since forgotten. */
  readonly total: number;
  readonly known: number;
  readonly gone: number;
  readonly day: string | undefined;
  readonly thisYear: number;
  readonly text: ImportText;
  readonly language: string | undefined;
}

/** The quiet line: how many of the messages were not read, and why. The held ones first, then the ones in an import since forgotten. */
function quietWords(counts: Counts, only: "held" | "gone" | "both"): { readonly quiet?: string } {
  const { total, known, gone, text } = counts;
  const lines: string[] = [];
  const held = known - gone;
  if (only !== "gone" && held > 0) {
    lines.push(text.heldNotRead(held, total, importDayWords(counts.day, counts.thisYear, counts.language)));
  }
  if (only !== "held" && gone > 0) {
    lines.push(text.goneNotRead(gone, total));
  }
  return lines.length === 0 ? {} : { quiet: lines.join(" ") };
}

// Every message was read by an earlier import: nothing new, or nothing kept when all of them rested on imports since forgotten.
function repeatStatus(counts: Counts): Pick<ImportStatus, "phase" | "line" | "quiet"> {
  const { total, text } = counts;
  if (counts.gone >= counts.known) {
    return { phase: "in_forgotten", line: text.inForgotten(total) };
  }
  return { phase: "nothing_new", line: text.nothingNew(total, importDayWords(counts.day, counts.thisYear, counts.language)), ...quietWords(counts, "gone") };
}

// A done import whose notes are held: what came of it.
function doneStatus(input: ImportStatusInput, extraction: Extraction, brought: number): Pick<ImportStatus, "phase" | "count" | "line" | "quiet"> {
  const total = extraction.history?.messages ?? 0;
  const known = Math.min(extraction.history?.known ?? 0, total);
  const text = importText(input.language);
  const counts: Counts = {
    total,
    known,
    gone: Math.min(extraction.history?.knownGone ?? 0, known),
    day: input.knownDay,
    thisYear: input.thisYear,
    text,
    language: input.language,
  };
  if (brought > 0) {
    return { phase: "brought", count: brought, line: text.newFacts(brought), ...quietWords(counts, "both") };
  }
  if (total > 0 && known >= total) {
    return repeatStatus(counts);
  }
  if (extraction.facts > 0) {
    return { phase: "none_kept", line: text.noneKept, ...quietWords(counts, "both") };
  }
  if (extraction.same > 0) {
    return { phase: "already_there", line: text.alreadyThere, ...quietWords(counts, "both") };
  }
  return { phase: "not_about_you", line: text.notAboutYou, ...quietWords(counts, "both") };
}

/**
 * The title and the state of an import. Messages new to an import are `messages - known`; `knownGone <= known <= read <= messages`. A done import whose notes are not
 * yet held (`brought` undefined) is told as still `reading`, with no line and no count: a number said before the notes are held would be another when they are.
 */
export function importStatus(input: ImportStatusInput): ImportStatus {
  const way = importWayOf(input);
  const title = importTitle(input.from, way, input.language);
  const { extraction, brought } = input;
  if (input.state === "forgotten") {
    const text = importText(input.language);
    return { way, title, phase: "forgotten", line: text.forgotten, later: text.forgottenLater };
  }
  if (extraction?.state !== "done" || brought === undefined) {
    return { way, title, phase: extraction?.state === "done" ? "reading" : inProgress(extraction) };
  }
  return { way, title, ...doneStatus(input, extraction, brought) };
}
