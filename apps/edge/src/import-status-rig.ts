// What the import tests share: an import as the status desk stores it. A test names the reading and the facts the notes hold, and gets the status the desk
// would have stored (`statusFor`, the one place the words are made), an in-memory source store to run the real `ImportStatusDesk` over, and the extraction
// a finished reading leaves. Not a test: nothing here asserts.

import type { HistoryExtraction, Source, SourceAmend, SourceExtraction, SourceStatus, SourceStore } from "@sylo/loop/sources";
import type { HeldImport } from "./import-brought.ts";
import type { ImportStatusHost } from "./import-status-desk.ts";
import { type SettledCounts, statusFor } from "./import-status-words.ts";
import { amended } from "./note-sources.ts";

/** A reading that is done, with the history it read when `history` is given (a paste has none). */
export function doneReading(history?: Partial<HistoryExtraction>, over: Partial<SourceExtraction> = {}): SourceExtraction {
  return {
    state: "done",
    chunks: 1,
    done: 1,
    facts: 26,
    same: 0,
    leftOut: 0,
    dropped: 0,
    skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
    ...(history === undefined ? {} : { history: { phase: "done", from: "2026-01-01", to: "2026-02-01", messages: 30, read: 30, ...history } }),
    ...over,
  };
}

const NONE = { facts: 0, again: 0 } as const satisfies SettledCounts;

/** The status the desk stores for `held` once settled with `counts` (just the facts brought, when a number is given), on the day `knownDay`, in the year 2026. */
export function statusOf(
  held: HeldImport,
  counts: number | Partial<SettledCounts> = 0,
  knownDay = "2026-10-15",
  reading?: SourceStatus["reading"],
): SourceStatus {
  const settled: SettledCounts = { ...NONE, ...(typeof counts === "number" ? { facts: counts } : counts) };
  return statusFor({
    state: held.state ?? "kept",
    ...(held.from === undefined ? {} : { from: held.from }),
    extraction: held.extraction,
    settled,
    knownDay,
    thisYear: 2026,
    ...(reading === undefined ? {} : { reading }),
  });
}

/** A source record as the desk reads it; only what the desk needs. */
export function importSource(id: string, over: Partial<Source> = {}): Source {
  return { source: id, kind: "import", at: 1000, version: 1, state: "kept", from: "chatgpt", ...over };
}

/** An in-memory store of import sources with what the desk asks of one (`get`, `list`, `amend`), amending as the real stores do. */
export function memorySources(): {
  readonly store: ImportStatusHost["sources"] & Pick<SourceStore, "get">;
  readonly put: (source: Source) => void;
  readonly all: () => Source[];
  readonly amends: { readonly source: string; readonly change: SourceAmend }[];
} {
  const held = new Map<string, Source>();
  const amends: { source: string; change: SourceAmend }[] = [];
  return {
    store: {
      get: async (id) => held.get(id),
      list: async ({ limit, before, kind }) =>
        [...held.values()]
          .filter(
            (each) =>
              (kind === undefined || each.kind === kind) &&
              (before === undefined || each.at < before.at || (each.at === before.at && each.source < before.source)),
          )
          .sort((one, other) => other.at - one.at || (other.source < one.source ? -1 : Number(other.source > one.source)))
          .slice(0, limit),
      amend: async (id, change) => {
        const was = held.get(id);
        if (was === undefined) {
          return undefined;
        }
        const next = amended(was, change);
        held.set(id, next);
        amends.push({ source: id, change });
        return next;
      },
    },
    put: (source) => void held.set(source.source, source),
    all: () => [...held.values()],
    amends,
  };
}
