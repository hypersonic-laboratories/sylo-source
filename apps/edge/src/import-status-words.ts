// How an import stands, said once (client protocol, change `import_status`; docs/architecture/mepedia.md). `ImportStatusDesk` is the only writer of the result and stores
// it on the import's source; every screen, the Journal's line and Sylo's end message read it. Pure: the source's state and origin, its reading's numbers, the facts the notes
// hold for it (settled depth only), one day and the year. No parameter is a string a person or an import supplied (security S1): every word below is fixed
// copy made from counts, a day, the origin's name and the phase.

import { importStatus, importWayOf } from "@sylo/loop/import-status";
import { type ImportLanguage, type ImportText, importText } from "@sylo/loop/import-status-text";
import type { ImportOrigin, SourceExtraction, SourceState, SourceStatus } from "@sylo/loop/sources";
import { forgottenStatus } from "@sylo/loop/sources";

/** What the notes hold for an import once it has ended: the settled depth. */
export interface SettledCounts {
  /** Facts it brought: not faded, first cited to it (`importBrought`). */
  readonly facts: number;
  /** Facts it only said again: cited by it, first learned from another source. */
  readonly again: number;
}

export interface StatusInput {
  readonly state: SourceState;
  readonly from?: ImportOrigin | undefined;
  readonly extraction: SourceExtraction | undefined;
  /** Present exactly at the settled depth (an end, a forget, a removal, another import's end); absent while a reading goes (progress depth). */
  readonly settled?: SettledCounts | undefined;
  /** The person's local day (`YYYY-MM-DD`) the earliest known line was brought in, and this year there. */
  readonly knownDay?: string | undefined;
  readonly thisYear: number;
  /** The span of the reading: its first begin, and the end that made it done, stopped or failed. */
  readonly reading?: { readonly began: number; readonly ended?: number } | undefined;
  /** The language the person set their app to (lab only): the words are said in it. English, as ever, when none. */
  readonly language?: ImportLanguage | undefined;
}

/** What the headline says while it goes, by how the import came in. */
function importingTitle(from: ImportOrigin | undefined, way: ReturnType<typeof importWayOf>, text: ImportText): string {
  const origin = from === undefined ? undefined : originName(from);
  if (way === "history") {
    return text.importingHistory(origin);
  }
  return way === "file" ? text.importingFile : text.importingPaste(origin);
}

function originName(from: ImportOrigin): string | undefined {
  switch (from) {
    case "chatgpt":
      return "ChatGPT";
    case "claude":
      return "Claude";
    case "gemini":
      return "Gemini";
    case "meta":
      return "Meta AI";
    case "muse":
      return "Muse";
    default:
      return undefined;
  }
}

/** The numbers of a deep import's reading, for every depth: only what the extraction says. */
function readingCounts(extraction: SourceExtraction | undefined): NonNullable<SourceStatus["counts"]> {
  const history = extraction?.history;
  if (history === undefined) {
    return {};
  }
  const known = Math.min(history.known ?? 0, history.messages);
  return {
    messages: history.messages,
    read: history.read,
    fresh: history.messages - known,
    known,
    ...(history.knownGone === undefined ? {} : { knownGone: Math.min(history.knownGone, known) }),
  };
}

/** What a deep import says while it reads, as its phase and its words. */
function historyStep(
  history: NonNullable<SourceExtraction["history"]>,
  text: ImportText,
): { readonly text: string; readonly paused: boolean; readonly reading: boolean } {
  switch (history.phase) {
    case "reading":
      return { text: history.day === undefined ? text.reading : text.readingMonth(text.month(history.day)), paused: false, reading: true };
    case "merging":
      return { text: text.tidying, paused: false, reading: false };
    case "pages":
      return {
        text: history.pages === undefined || history.pages.of < 1 ? text.writingPages : text.writingPagesOf(history.pages.done, history.pages.of),
        paused: false,
        reading: false,
      };
    case "paused":
      return { text: history.paused === "sparks" ? text.pausedSparks : text.pausedSoon, paused: true, reading: false };
    case "done":
      return { text: text.done, paused: false, reading: false };
  }
}

function span(input: StatusInput): Pick<SourceStatus, "reading"> {
  return input.reading === undefined ? {} : { reading: input.reading };
}

// A reading that goes: its step, and for a history partly brought in before, how many of the new messages are read and how many were brought in on which day.
function goingStatus(input: StatusInput, title: string, text: ImportText): SourceStatus {
  const { extraction } = input;
  const counts = readingCounts(extraction);
  const history = extraction?.history;
  if (history === undefined) {
    const parts =
      extraction !== undefined && extraction.chunks > 1 && extraction.done > 0 ? text.readingParts(extraction.done, extraction.chunks) : text.reading;
    return { phase: "reading", title, line: parts, ...span(input) };
  }
  const step = historyStep(history, text);
  const known = counts.known ?? 0;
  const fresh = counts.fresh ?? 0;
  const newRead = text.newRead(Math.max(0, Math.min(fresh, history.read - known)), fresh);
  const on = text.day(input.knownDay, input.thisYear);
  return {
    phase: step.paused ? "paused" : "reading",
    title,
    line: known > 0 && step.reading ? `${step.text} · ${newRead}` : step.text,
    ...(known > 0 ? { detail: text.broughtIn(known, on) } : {}),
    counts,
    ...span(input),
  };
}

// Why a reading stopped short, in fixed words: the allowance (how far it got when messages are left), the keys, or something that went wrong.
function whyStopped(extraction: SourceExtraction, carryOn: boolean, text: ImportText): string {
  const reached = extraction.history?.day === undefined ? undefined : text.month(extraction.history.day);
  switch (extraction.cut) {
    case "keys":
      return text.cutKeys;
    case "spend":
    case "calls":
      return carryOn && reached !== undefined ? text.cutSpendReached(reached) : text.cutSpend;
    default:
      return text.cutWrong;
  }
}

// A reading that ended without finishing: what it found, and why it stopped. Carry on is offered only for an allowance spent with messages left to read.
function stoppedStatus(input: StatusInput, extraction: SourceExtraction, text: ImportText): SourceStatus {
  const history = extraction.history;
  const lead = text.leadFacts(input.settled?.facts ?? 0);
  const carryOn = history !== undefined && extraction.cut === "spend" && history.read < history.messages;
  const counts = { ...readingCounts(extraction), ...(input.settled === undefined ? {} : settledMembers(input.settled)) };
  const base = { counts, ...span(input) };
  if (extraction.cut === "person") {
    return { phase: "stopped", title: text.titleStopped, line: `${lead}${text.stoppedReading}`, ...base };
  }
  if (extraction.done === 0 && !carryOn) {
    return { phase: "failed", title: text.titleDidNotFinish, line: text.couldNotRead, ...base };
  }
  return {
    phase: "stopped",
    title: text.titlePart,
    line: `${lead}${whyStopped(extraction, carryOn, text)}`,
    ...base,
    ...(carryOn ? { carryOn: true as const } : {}),
  };
}

function settledMembers(settled: SettledCounts): NonNullable<SourceStatus["counts"]> {
  return { facts: settled.facts, again: settled.again };
}

/**
 * An import's status: `forgetting` aside (`forgettingStatus`), the words of where it stands, for the depth the input has. A forgotten source is the tombstone's, and an import
 * done is `importStatus`'s (the one place the done words are made, here moved server side): its title, its state line and its quiet second line as `detail`.
 */
export function statusFor(input: StatusInput): SourceStatus {
  const { extraction } = input;
  const text = importText(input.language);
  if (input.state === "forgotten") {
    return forgottenStatus(
      {
        ...(input.from === undefined ? {} : { from: input.from }),
        ...(extraction === undefined ? {} : { extraction }),
        ...(input.reading === undefined ? {} : { status: { reading: input.reading } }),
      },
      input.language,
    );
  }
  const way = importWayOf({ ...(input.from === undefined ? {} : { from: input.from }), ...(extraction === undefined ? {} : { extraction }) });
  if (extraction?.state === "stopped") {
    return stoppedStatus(input, extraction, text);
  }
  if (extraction === undefined || extraction.state === "reading" || input.settled === undefined) {
    // A reading that is done is always told settled; asked without the counts it stays a reading, as a number said before the notes are held would be another after.
    return goingStatus(
      extraction === undefined ? input : { ...input, extraction: { ...extraction, state: "reading" } },
      importingTitle(input.from, way, text),
      text,
    );
  }
  return doneStatus(input, extraction, input.settled);
}

// A reading that is done, said by `importStatus`: its title, its state line and its quiet second line as `detail`, with the counts the notes and pages hold.
function doneStatus(input: StatusInput, extraction: SourceExtraction, settled: SettledCounts): SourceStatus {
  const said = importStatus({
    state: input.state,
    language: input.language,
    ...(input.from === undefined ? {} : { from: input.from }),
    extraction,
    brought: settled.facts,
    ...(input.knownDay === undefined ? {} : { knownDay: input.knownDay }),
    thisYear: input.thisYear,
  });
  return {
    phase: said.phase,
    title: said.title,
    ...(said.line === undefined ? {} : { line: said.line }),
    ...(said.quiet === undefined ? {} : { detail: said.quiet }),
    counts: { ...readingCounts(extraction), ...settledMembers(settled) },
    ...span(input),
  };
}

/** A forget in flight: the title, the one word, and nothing else (no count, no state line), until the forgetting is done or refused. */
export function forgettingStatus(held: { readonly status?: Pick<SourceStatus, "reading"> | undefined }, language?: string): SourceStatus {
  const { forgetting } = importText(language);
  return {
    phase: "forgetting",
    title: forgetting,
    line: forgetting,
    quiet: true,
    ...(held.status?.reading === undefined ? {} : { reading: held.status.reading }),
  };
}

/** The day a time falls on is the host's to say; this only names what a status needs of an extraction: the time of the earliest known line. */
export function knownAtOf(extraction: SourceExtraction | undefined): number | undefined {
  return extraction?.history?.knownAt;
}
