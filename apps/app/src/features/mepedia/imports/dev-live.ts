/**
 * Dev, sample-data build only: an import made up from a made-up Mepedia (`/mepedia/importing?mock=<percent>&grow=<pages>&phase=…`), read
 * through the same `liveView` the real one is, so what is drawn is the real screen's own code on stand-in data. Never a real import.
 */

import { t } from "@lingui/core/macro";
import type { LocalImport } from "../../chat/paste/import-desk";
import { canTryAgain, originOf, type Reading } from "../../chat/paste/import-words";
import type { ImportFrom } from "../assistants";
import type { NotedLine, NotedSubject } from "../noted/source";
import type { PageEntry } from "../pages/source";
import { devSources } from "./dev-sources";
import type { LiveSeed } from "./ImportLiveScreen";
import { type ImportLive, liveView } from "./live-view";
import { newFacts, statusView, type WireStatus } from "./status-view";

const SOURCE = "mock-import";

export function mockSeed(
  pages: readonly PageEntry[],
  percent: number,
  phase: string | undefined,
  way: { readonly kind?: "quick" | "deep"; readonly from?: ImportFrom; readonly code?: string; readonly history?: boolean } = {},
): LiveSeed {
  // a paste turned away after Import was left: the view that has the person says why (`&phase=refused&code=offline|busy|full|too_large`)
  if (phase === "refused") {
    const code = way.code ?? "offline";
    const refused: LocalImport = {
      importId: "mock",
      id: "p:mock",
      surface: "screen",
      thread: null,
      at: Date.now(),
      from: originOf(way.from ?? "ChatGPT"),
      lines: 559,
      parts: 13,
      received: 3,
      status: "refused",
      code,
      again: canTryAgain(code),
    };
    return { live: undefined, pages, refused };
  }
  const pct = Math.max(0, Math.min(100, percent));
  const lines = pages
    .flatMap((page) => page.lines)
    .filter((line, i, all) => all.findIndex((each) => each.id === line.id) === i)
    .sort((a, b) => a.at - b.at);
  // a made-up import lands over three minutes, as a real one does (the made-up world's own facts are spread over weeks)
  const span = 3 * 60_000;
  const start = Date.now() - span - 20_000;
  const landed = new Map(lines.map((line, i) => [line.id, Math.round(start + (i / Math.max(1, lines.length - 1)) * span)] as const));
  // `&phase=repeat`: the same file read again, which made nothing and said three facts again; `&history=1&phase=allknown`: a history brought in whole before,
  // none of it read again (capability `import_known`)
  // `&history=1&phase=inforgotten`: the same, and every one of those messages was in an import since forgotten; `&phase=forgotten`: this import was forgotten
  const forgotten = phase === "forgotten";
  const repeat = phase === "repeat" || phase === "allknown" || phase === "inforgotten" || forgotten;
  const kept = new Set(repeat ? [] : lines.slice(0, Math.round((lines.length * pct) / 100)).map((line) => line.id));
  const shown = pages
    .map(
      (page): PageEntry => ({
        ...page,
        lines: page.lines.filter((line) => kept.has(line.id)).map((line) => ({ ...line, at: landed.get(line.id) ?? line.at })),
      }),
    )
    .filter((page) => page.lines.length > 0);
  // the first page a fact is on is who it is about
  const about = new Map<string, NotedSubject>();
  for (const page of pages) for (const line of page.lines) if (!about.has(line.id)) about.set(line.id, { name: page.name, kind: page.kind } as NotedSubject);
  const notes: NotedLine[] = lines
    .filter((line) => kept.has(line.id))
    .map((line) => ({
      id: line.id,
      text: line.text,
      at: landed.get(line.id) ?? line.at,
      by: "import",
      sources: [{ source: SOURCE }],
      ...(about.has(line.id) ? { about: [about.get(line.id) as NotedSubject] } : {}),
      ...(line.sensitive === true ? { sensitive: true as const } : {}),
    }));
  const chunks = way.history === true ? 700 : 163;
  const done = phase === undefined || phase === "reading";
  const reading: Reading = forgotten
    ? { ...historyReading(chunks, pct, "forgotten"), sourceState: "forgotten" }
    : way.history === true
      ? historyReading(chunks, pct, phase)
      : done
        ? { state: "reading", chunks, done: Math.floor((chunks * pct) / 100) }
        : phase === "cut"
          ? { state: "stopped", chunks, done: 136 }
          : phase === "stopped"
            ? { state: "stopped", chunks, done: Math.floor((chunks * pct) / 100) }
            : { state: "done", chunks, done: chunks };
  // the server's words for the made-up state (the real ones come from the edge's status desk); the screens draw them as they would the real ones
  const again = reading.state === "reading" ? 0 : repeat ? 3 : phase === "somedone" ? 2 : way.history === true && phase === "done" ? 12 : 0;
  const known = Array.from(
    { length: again },
    (_, i): NotedLine => ({
      id: `dev-known-${i}`,
      text: `A made-up fact this import said again (${i + 1}).`,
      at: Date.now() - (i + 2) * 86_400_000,
      by: "sylo",
      sources: [{ source: "older-import" }, { source: SOURCE }],
    }),
  );
  const withStatus: Reading = {
    ...reading,
    status: devStatus({ phase, history: way.history === true, from: way.from ?? "ChatGPT", facts: notes.length, again, pct, reading }),
  };
  const entry: LocalImport = {
    importId: "mock",
    id: "p:mock",
    surface: "screen",
    thread: null,
    at: 0,
    from: originOf(way.from ?? "ChatGPT"),
    lines: 559,
    parts: 12,
    received: phase === "sending" ? 7 : 12,
    status: phase === "sending" ? "sending" : "made",
    source: SOURCE,
    again: false,
    ...(way.kind === "quick" ? {} : { full: true as const }),
  };
  const now = Date.now();
  const live = liveView({
    imports: [entry],
    reading: () => withStatus,
    percent: () => pct * 0.8,
    lines: [...notes, ...known],
    pages: shown,
    now,
    dismissed: new Set(),
  });
  // the import's record (the paste, its words, what it named most, Forget) is the real one, over a made-up store of this one import; Forget completes there
  const sources = devSources({
    source: SOURCE,
    facts: notes.length + known.length,
    made: notes.length,
    same: again,
    from: entry.from,
    body: way.kind === "quick",
    percent: done ? pct : 100,
    ...(withStatus.status === undefined ? {} : { status: withStatus.status }),
    ...(reading.sourceState === "forgotten" ? { forgottenAt: Date.now() - 3 * 3_600_000 } : {}),
    ...(reading.history === undefined ? {} : { history: reading.history }),
  });
  return { live, pages: shown, lines: [...notes, ...known], sources };
}

const HISTORY_FROM = "2023-01-02";
const HISTORY_TO = "2025-12-30";

/**
 * A history import's reading in a made-up state (`&history=1&phase=reading|merging|pages|paused|sparks|spend|done`, `mock` the percent across the
 * months, or across the pages): the same shape your Sylo sends as `extraction.history`.
 */
function historyReading(chunks: number, pct: number, phase: string | undefined): Reading {
  // `&phase=allknown|somedone|someread`: 20 messages of which all, or 6, were brought in before (capability `import_known`), two days ago
  const knownAt = Date.now() - 2 * 86_400_000;
  const twenty = { from: HISTORY_FROM, to: HISTORY_TO, messages: 20 } as const;
  const span = Date.parse(`${HISTORY_TO}T00:00:00Z`) - Date.parse(`${HISTORY_FROM}T00:00:00Z`);
  const day = new Date(Date.parse(`${HISTORY_FROM}T00:00:00Z`) + (span * pct) / 100).toISOString().slice(0, 10);
  const common = { from: HISTORY_FROM, to: HISTORY_TO, messages: 15_000 } as const;
  const pages = { done: Math.round((168 * pct) / 100), of: 168 };
  switch (phase) {
    case "allknown":
      return { chunks, state: "done", done: chunks, history: { ...twenty, phase: "done", read: 20, known: 20, knownAt } };
    case "inforgotten":
      return { chunks, state: "done", done: chunks, history: { ...twenty, phase: "done", read: 20, known: 20, knownAt, knownGone: 20 } };
    case "forgotten":
      return { chunks, state: "done", done: chunks, history: { ...twenty, messages: 23, phase: "done", read: 23 } };
    case "somedone":
      return { chunks, state: "done", done: chunks, history: { ...twenty, phase: "done", day: HISTORY_TO, read: 20, known: 6, knownAt } };
    case "someread":
      return { chunks, state: "reading", done: Math.floor((chunks * pct) / 100), history: { ...twenty, phase: "reading", day, read: 14, known: 6, knownAt } };
    case "merging":
      return { chunks, state: "reading", done: chunks - 1, history: { ...common, phase: "merging", day: HISTORY_TO, read: 15_000 } };
    case "pages":
      return { chunks, state: "reading", done: chunks, history: { ...common, phase: "pages", day: HISTORY_TO, read: 15_000, pages } };
    case "paused":
      return {
        chunks,
        state: "reading",
        done: Math.floor((chunks * pct) / 100),
        history: { ...common, phase: "paused", paused: "provider", day, read: Math.round(150 * pct) },
      };
    case "sparks":
      return { chunks, state: "reading", done: chunks, history: { ...common, phase: "paused", paused: "sparks", day: HISTORY_TO, read: 15_000, pages } };
    case "spend":
      return {
        chunks,
        state: "stopped",
        done: Math.floor((chunks * pct) / 100),
        history: { ...common, phase: "paused", paused: "sparks", day, read: Math.round(150 * pct) },
      };
    case "done":
      return { chunks, state: "done", done: chunks, history: { ...common, phase: "done", day: HISTORY_TO, read: 15_000, pages: { done: 168, of: 168 } } };
    default:
      return { chunks, state: "reading", done: Math.floor((chunks * pct) / 100), history: { ...common, phase: "reading", day, read: Math.round(150 * pct) } };
  }
}

type DevStatusInput = {
  readonly phase: string | undefined;
  readonly history: boolean;
  readonly from: ImportFrom;
  readonly facts: number;
  readonly again: number;
  readonly pct: number;
  readonly reading: Reading;
};

/**
 * The status the edge would write for a made-up import: its words in the server's own shape (title, line, counts, span), so the screens draw a stand-in as
 * they draw the real thing. Sample-data build only; these words are a stand-in for the server's, never read by a real import.
 */
function devStatus(input: DevStatusInput): WireStatus {
  const { phase, history, from, facts, again, reading } = input;
  const began = Date.now() - 3 * 60_000;
  const app = from === "Another app" ? undefined : from;
  const done = history ? `Imported your ${app ?? ""} history`.replace("  ", " ") : app === undefined ? "Imported a paste" : `Imported from ${app}`;
  const going = history ? `Importing your ${app ?? ""} history`.replace("  ", " ") : app === undefined ? "Importing memories" : `Importing from ${app}`;
  const span = { began };
  if (phase === "forgotten") {
    return {
      phase: "forgotten",
      title: done,
      line: "Forgotten. Nothing from it is kept.",
      later: "Forgotten later",
      quiet: true,
      reading: { began, ended: began + 36_000 },
    };
  }
  if (phase === "allknown" || phase === "repeat") {
    return {
      phase: "nothing_new",
      title: done,
      line: "Nothing new. You brought in these 20 messages on Nov 7.",
      counts: { facts: 0, again },
      reading: { began, ended: began + 36_000 },
    };
  }
  if (phase === "inforgotten") {
    return {
      phase: "in_forgotten",
      title: done,
      line: "Nothing kept. These 20 messages were in an import you forgot.",
      counts: { facts: 0, again: 0 },
      reading: { began, ended: began + 36_000 },
    };
  }
  if (phase === "cut" || phase === "spend") {
    return {
      phase: "stopped",
      title: t`Imported part of it`,
      line: "Read part of it: this import used up its allowance",
      carryOn: true,
      reading: { began, ended: began + 90_000 },
    };
  }
  if (phase === "stopped") return { phase: "stopped", title: t`Import stopped`, line: "Stopped reading", reading: { began, ended: began + 30_000 } };
  if (reading.state === "reading") {
    const paused = phase === "paused" || phase === "sparks";
    return {
      phase: paused ? "paused" : "reading",
      title: going,
      line: paused ? "Paused, carries on soon" : "Reading…",
      ...(phase === "someread" ? { detail: t`6 you brought in on Nov 7` } : {}),
      reading: span,
    };
  }
  return {
    phase: "brought",
    title: done,
    line: newFacts(facts),
    ...(phase === "somedone" ? { detail: t`6 of these 20 messages you brought in on Nov 7 were not read again.` } : {}),
    counts: { facts, again },
    reading: { began, ended: began + 180_000 },
  };
}

/** The bar in a made-up state, for a headless capture: `/mepedia?importbar=sending|reading|done|cut|stopped` in the sample-data build. */
export function devBar(kind: string | undefined): ImportLive | undefined {
  const base = {
    key: "mock",
    source: "mock",
    from: "ChatGPT" as const,
    chunks: 163,
    factRows: [],
    knownRows: [],
    pageRows: [],
    hidden: 0,
    moments: [],
    born: new Map<string, number>(),
  };
  const view = (status: WireStatus | undefined) => statusView(status);
  switch (kind) {
    case "sending":
      return { ...base, phase: "sending", status: view(undefined), line: "Sending 7 of 12", fraction: 7 / 12, going: false, chunksDone: 0 };
    case "reading":
      return {
        ...base,
        phase: "reading",
        status: view({ phase: "reading", title: t`Importing from ChatGPT`, line: "Reading 41 of 163 parts" }),
        title: t`Importing from ChatGPT`,
        line: "Reading 41 of 163 parts",
        fraction: 41 / 163,
        going: true,
        chunksDone: 41,
      };
    case "done":
      return devEnded(base, { phase: "brought", title: t`Imported from ChatGPT`, line: newFacts(922), counts: { facts: 922, again: 0 } }, "done");
    case "cut":
      return devEnded(
        base,
        { phase: "stopped", title: t`Imported part of it`, line: "Read part of it: this import used up its allowance", carryOn: true },
        "cut",
      );
    case "stopped":
      return devEnded(base, { phase: "stopped", title: t`Import stopped`, line: "Stopped reading" }, "stopped");
    default:
      return undefined;
  }
}

function devEnded(
  base: Omit<ImportLive, "phase" | "status" | "line" | "going" | "chunksDone">,
  status: WireStatus,
  phase: "done" | "cut" | "stopped",
): ImportLive {
  return { ...base, phase, status: statusView(status), title: status.title, line: status.line ?? "", fraction: 1, going: false, chunksDone: 136 };
}
