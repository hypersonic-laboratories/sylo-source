/**
 * What the app says of a paste that goes to your Sylo as a source (client protocol, rules 447 to 466), in fixed words: the local bubble while the
 * parts go, why one was turned away, and how the reading of a paste stands. Only counts, codes and enumerated words go in; nothing of the paste does.
 */
import { plural, t } from "@lingui/core/macro";
import type { Extraction, ExtractionState, SourceOrigin, SourceState } from "@sylo/protocol/client/frames";

import type { ImportFrom } from "../../mepedia/assistants";
import { cardLine, isNotAboutYou, statusView, type Tone, type WireStatus } from "../../mepedia/imports/status-view";

/** The origin a device sends for the app the person pasted from; a file the person chose is `file`. Nothing is read out of the words to tell. */
export function originOf(from: ImportFrom | "file"): SourceOrigin {
  switch (from) {
    case "ChatGPT":
      return "chatgpt";
    case "Claude":
      return "claude";
    case "Gemini":
      return "gemini";
    case "Meta AI":
      return "meta";
    case "Muse":
      return "muse";
    case "file":
      return "file";
    default:
      return "unknown";
  }
}

/** The app a source came from, for its logo: none for a file, which has no app. */
export function fromOrigin(origin: SourceOrigin): ImportFrom | undefined {
  switch (origin) {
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
    case "unknown":
      return "Another app";
    default:
      return undefined;
  }
}

/** Where an import source opens: its Importing view, the one place an import is (../../mepedia/imports/routes), going and done. */
export const sourcePath = (source: string): string => `/mepedia/importing?source=${encodeURIComponent(source)}`;

/**
 * What a held source says of its reading: the state and the numbers of its `extraction` that a bar is drawn from, and the `status` the server made of how it
 * stands (./../../mepedia/imports/status-view), which is where every word and count on a screen comes from. A reading with no source state is of a kept source.
 */
export type Reading = {
  readonly state: ExtractionState;
  readonly chunks: number;
  readonly done: number;
  /** A deep import's own progress (capability `history_import`): the day it has reached, then the tidy, the pages, or why it waits. */
  readonly history?: NonNullable<Extraction["history"]>;
  readonly from?: SourceOrigin;
  readonly sourceState?: SourceState;
  /** Why the reading was cut, when it was (`extraction.cut`): only to tell a stop by the person from one that was not (a stop that was not warns). */
  readonly cut?: Extraction["cut"];
  /** How the server says the import stands (capability `import_status`). Absent from a server without it: screens then show the neutral state. */
  readonly status?: WireStatus;
};

/** Parts sent: "Pasting…" until one is answered, then how many of them are held (a whole history is "sent", not pasted). A paste of one part has nothing to count. */
export function pastingWords(received: number, parts: number, full = false): string {
  if (parts > 1 && received > 0) {
    const held = Math.min(received, parts);
    return full ? t`Sending ${held} of ${parts} parts` : t`Pasting ${held} of ${parts} parts`;
  }
  return full ? t`Sending…` : t`Pasting…`;
}

/** How an import came in. */
export type ImportWay = "history" | "file" | "paste";

/** How a source came in: a history reading (`extraction.history`) is "history", origin "file" is "file", else "paste". A forgotten source keeps its extraction, so its way survives. */
export function wayOf(source: {
  readonly from?: SourceOrigin | undefined;
  readonly history?: unknown;
  readonly extraction?: { readonly history?: unknown } | undefined;
}): ImportWay {
  if (source.history !== undefined || source.extraction?.history !== undefined) return "history";
  return source.from === "file" ? "file" : "paste";
}

/**
 * The import message's fixed words (rule 453, "Pasted 148 lines from ChatGPT") in the words of how it came in (`wayOf`, which a forgotten source
 * keeps): "Imported 218 messages from ChatGPT" for a history, "Imported 12 lines from a file" for a file. Text pasted is as the server said it. With no way
 * yet (the source is not held), neither "Pasted" nor a count is said: "Imported from ChatGPT", or "An import" where it names no app.
 */
export function bubbleText(text: string, way: ImportWay | undefined): string {
  const fixed = /^Pasted (\d+) lines?(?: from (.+))?$/u.exec(text);
  if (fixed === null) return text;
  const n = Number(fixed[1]);
  const source = fixed[2] === undefined ? undefined : fixed[2] === "a file" ? t`a file` : fixed[2];
  // with nowhere said it came from either, a bare "Imported" would be a one-word line: the noun alone
  if (way === undefined) return source === undefined ? t`An import` : t`Imported from ${source}`;
  if (way === "paste")
    return source === undefined
      ? plural(n, { one: "Pasted # line", other: "Pasted # lines" })
      : plural(n, { one: `Pasted # line from ${source}`, other: `Pasted # lines from ${source}` });
  if (way === "history") {
    return source === undefined
      ? plural(n, { one: "Imported # message", other: "Imported # messages" })
      : plural(n, { one: `Imported # message from ${source}`, other: `Imported # messages from ${source}` });
  }
  return source === undefined
    ? plural(n, { one: "Imported # line", other: "Imported # lines" })
    : plural(n, { one: `Imported # line from ${source}`, other: `Imported # lines from ${source}` });
}

/** A history import this device's Sylo still holds: waiting by itself (`paused`), or stopped for its allowance until Carry on (`stopped`). Only one import is read at a time. */
export type Holding = "paused" | "stopped";

/** Why a part was turned away, and any code a device does not know, in plain words (rule 450). `offline` and `unknown` are what the session says of a part it could not send or give an answer for. `holding`: a history import is still held, which is why a new one is turned away. */
export function refusalWords(code: string, holding?: Holding): string {
  if (holding !== undefined && (code === "busy" || code === "too_many")) {
    return holding === "paused"
      ? t`Sylo reads one import at a time, and another is paused and carries on by itself. Try this one when that is done.`
      : t`Sylo reads one import at a time, and another stopped when it used up its allowance. Carry it on, or let it go, first.`;
  }
  switch (code) {
    case "busy":
      return t`Your Sylo is busy reading another one. Try again in a moment.`;
    case "too_many":
      return t`Your Sylo is still reading another import, or has taken a lot today. Try again later.`;
    case "too_large":
      return t`That’s more than 1 MB. Try a smaller one.`;
    case "full":
      return t`Your Sylo has no room to keep more imports. Forget an older source first.`;
    case "unavailable":
      return t`Your Sylo isn’t keeping new facts right now (Remember is off).`;
    case "offline":
      return t`You’re offline, so that wasn’t sent. Try again when you’re back.`;
    case "unknown":
      return t`Couldn’t tell whether that went through. Try again.`;
    default:
      return t`That didn’t go through. Try again.`;
  }
}

/** Which of a reading's states holds a history import: waiting by itself, or stopped for its allowance. Only the server's status says which (`carryOn`). */
export function holdingOf(reading: Reading): Holding | undefined {
  if (reading.history === undefined) return undefined;
  const view = statusView(reading.status);
  if (view.phase === "paused") return "paused";
  return view.carryOn ? "stopped" : undefined;
}

/** Whether pasting again can help: not for a paste that is too large, or while Remember is off or the sources are full (the person acts first). */
export function canTryAgain(code: string): boolean {
  return code !== "too_large" && code !== "unavailable" && code !== "full";
}

export type ReadingLine = {
  readonly text: string;
  readonly tone: Tone;
  /** The paste was read and nothing in it was about the person: the way on is to send it as a message, from the source. */
  readonly send?: boolean;
};

/** A paste read in at most this many chunks (about 60,000 characters) can be sent on as one message; a whole history can't. */
export const SEND_MAX_CHUNKS = 20;

/**
 * The second line of an import's bubble: the line the server made of how the import stands (./../../mepedia/imports/status-view). Nothing before the source
 * has a status (not held yet, or a server without `import_status`): the card then has its first line only.
 */
export function readingLine(reading: Reading | undefined): ReadingLine | undefined {
  if (reading === undefined) return undefined;
  const view = statusView(reading.status, reading.cut);
  const line = cardLine(view);
  if (line === undefined) return undefined;
  // nothing about the person: a paste can be sent on as a message, a whole history can't (its words are not read back)
  return { ...line, ...(isNotAboutYou(view) && reading.chunks <= SEND_MAX_CHUNKS && reading.history === undefined ? { send: true } : {}) };
}

/** The line read aloud for a bubble: what it says, then how the reading stands. */
export function bubbleLabel(text: string, line: ReadingLine | undefined): string {
  return line === undefined ? text : `${text}. ${line.text}`;
}
