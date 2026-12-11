// How an import stands, made once by the server and stored on its source (client protocol, change `import_status`; docs/architecture/mepedia.md). `ImportStatusDesk`
// is the only writer of that status: the replay's and the reader's progress, an import's end, a forget in flight, and the settling that follows any change in the
// facts all come here. Two depths. Progress (every amend while a reading goes) is made from the extraction alone, with no notes read and no count of facts;
// settled (an end, a forget, a removal, another import's end) reads the notes as they stand and counts them in one place,
// `importCounts`. A screen, the Journal's line and Sylo's end message only read what is stored here, so none of them can say an import another way.
//
// Nothing an import held reaches a word of the status (security S1): `statusFor` takes numbers, days, the origin and the phase. The log lines say phases and counts.

import { importLanguage } from "@sylo/loop/import-status-text";
import type { Source, SourceExtraction, SourceStatus, SourceStore } from "@sylo/loop/sources";
import { type DayOf, importCounts } from "./import-brought.ts";
import { forgettingStatus, knownAtOf, type SettledCounts, statusFor } from "./import-status-words.ts";
import { type Log, logEvent } from "./log.ts";

/** What of the notes the counts are made from: whether a note is faded, and where it was learned and cited. */
interface NoteForCount {
  readonly faded?: boolean;
  readonly sources?: readonly { readonly source: string }[];
}

export interface ImportStatusHost {
  readonly sources: Pick<SourceStore, "get" | "list" | "amend">;
  /** The notes as they stand, for the settled depth. */
  readonly notes: () => Promise<readonly NoteForCount[]>;
  readonly dayOf: DayOf;
  readonly now: () => number;
  /** Tells every connection these sources changed (the `source` frames and the `sources` that follows them), and the outbox. */
  readonly tell: (touched: readonly string[]) => Promise<void>;
  /** The Journal's lines follow what settling changed: said again from the stored statuses, in place. Never throws into the settling. */
  readonly moved?: (which: "all" | readonly string[]) => Promise<void>;
  /** Whether sources can be read now. */
  readonly ready: () => boolean;
  /** The language the person set their app to (lab only), which the status words follow; none says them in English. */
  readonly language?: () => string | undefined;
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
}

/** What the replay and the reader write a reading with: its progress, and its end. */
export interface ImportStatusWriter {
  /** A reading goes: its extraction and the progress status that tells it, in one amend; the source as stored, or undefined for none. */
  readonly progress: (
    source: string,
    extraction: SourceExtraction,
    how?: { readonly began?: number; readonly anchor?: Source["anchor"]; readonly hasBody?: boolean },
  ) => Promise<Source | undefined>;
  /** A reading ended (done, stopped or failed): its extraction and the settled status, in one amend. */
  readonly end: (source: string, extraction: SourceExtraction, how: { readonly ended: number; readonly began?: number }) => Promise<Source | undefined>;
}

const same = (one: SourceStatus | undefined, other: SourceStatus | undefined): boolean => JSON.stringify(canonical(one)) === JSON.stringify(canonical(other));

// Keys in order, so two statuses with the same members are the same however they were read.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, each]) => each !== undefined)
        .sort(([one], [other]) => (one < other ? -1 : Number(one > other)))
        .map(([key, each]) => [key, canonical(each)]),
    );
  }
  return value;
}

/** The imports to settle, with `more` asked as well. */
function merged(held: "all" | Set<string> | undefined, more: "all" | Iterable<string>): "all" | Set<string> {
  return more === "all" || held === "all" ? "all" : new Set([...(held ?? []), ...more]);
}

/** The most imports a settling reads: sources are listed in pages of this many. */
const PAGE = 200;

export class ImportStatusDesk implements ImportStatusWriter {
  readonly #host: ImportStatusHost;
  readonly #log: Log;
  /** The imports being forgotten by this object now: settling leaves their status as the forget made it. */
  readonly #forgetting = new Set<string>();
  /** Writes and settlings run one at a time, so a settling never overwrites a status a reading wrote while it counted. */
  #turn: Promise<unknown> = Promise.resolve();
  /** The imports whose `forgetting` status the next settling may move: their forget is over, or none is in flight after a restart (`forgetDone`, `recover`). */
  readonly #revive = new Set<string>();
  #recovered = false;
  #settling: Promise<void> | undefined;
  #again: "all" | Set<string> | undefined;
  /** What was asked to settle while the keys were away (`#settleNow` cannot read the notes then): settled at the next `recover`, which runs when they come. */
  #waiting: "all" | Set<string> | undefined;

  constructor(host: ImportStatusHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  progress: ImportStatusWriter["progress"] = (source, extraction, how) =>
    this.#inTurn(async () => {
      const held = await this.#host.sources.get(source);
      if (held === undefined || held.state === "forgotten") {
        return undefined;
      }
      const began = held.status?.reading?.began ?? how?.began ?? held.at;
      const more = {
        ...(how?.anchor === undefined ? {} : { anchor: how.anchor }),
        ...(how?.hasBody === undefined ? {} : { hasBody: how.hasBody }),
      };
      if (this.#isForgetting(held)) {
        return this.#host.sources.amend(source, { extraction, status: forgettingStatus({ status: { reading: { began } } }, this.#host.language?.()), ...more });
      }
      const status = statusFor({
        language: importLanguage(this.#host.language?.()),
        state: held.state,
        ...(held.from === undefined ? {} : { from: held.from }),
        extraction,
        ...(await this.#days(extraction)),
        reading: { began },
      });
      return this.#host.sources.amend(source, { extraction, status, ...more });
    }).then(async (stored) => {
      if (stored !== undefined) {
        await this.#host.tell([source]);
      }
      return stored;
    });

  end: ImportStatusWriter["end"] = (source, extraction, how) =>
    this.#inTurn(async () => {
      const held = await this.#host.sources.get(source);
      if (held === undefined || held.state === "forgotten") {
        return undefined;
      }
      const began = held.status?.reading?.began ?? how.began ?? held.at;
      const reading = { began, ended: Math.max(began, how.ended) };
      // A forget in flight owns the status until its outcome: the reading is kept (the forget may be refused), the status stays `forgetting`.
      if (this.#isForgetting(held)) {
        return this.#host.sources.amend(source, { extraction, status: forgettingStatus({ status: { reading } }, this.#host.language?.()) });
      }
      const counts = await this.#countsOf([source]);
      const status = statusFor({
        language: importLanguage(this.#host.language?.()),
        state: held.state,
        ...(held.from === undefined ? {} : { from: held.from }),
        extraction,
        settled: counts.get(source) ?? NONE,
        ...(await this.#days(extraction)),
        reading,
      });
      const stored = await this.#host.sources.amend(source, { extraction, status });
      this.#log("import.status", { stage: "end", phase: status.phase, facts: status.counts?.facts, again: status.counts?.again });
      return stored;
    }).then(async (stored) => {
      if (stored !== undefined) {
        await this.#host.tell([source]);
      }
      return stored;
    });

  /**
   * A forget of this import is about to run (`SourcesDesk`): its status says `forgetting`, quiet, before the first fact goes, so no screen counts what is going. False
   * for a source that is not a kept or deleted import. `forgetDone` follows, whatever the forgetting came to.
   */
  async forgetting(source: string): Promise<boolean> {
    const stored = await this.#inTurn(async () => {
      const held = await this.#host.sources.get(source);
      if (held === undefined || held.kind !== "import" || held.state === "forgotten") {
        return undefined;
      }
      this.#forgetting.add(source);
      return this.#host.sources.amend(source, { status: forgettingStatus(held, this.#host.language?.()) });
    });
    if (stored === undefined) {
      return false;
    }
    await this.#host.tell([source]);
    return true;
  }

  /**
   * The forget came to an end, done or refused or failed: the status is settled again from what the source is now. A forgotten source's is the tombstone's, which the
   * store made in the step that forgot; a refused or failed forget restores the settled status, so nothing is left saying `forgetting`.
   */
  async forgetDone(source: string): Promise<void> {
    this.#forgetting.delete(source);
    this.#revive.add(source);
    await this.settle([source]);
  }

  /**
   * Every status is made again from the reading and the facts as they stand, and the ones that changed are stored and told (a forget moved the facts of the others, an
   * end archived some). A call while one runs makes it look once more before it resolves. The Journal's lines follow in the same pass.
   */
  settle(which: "all" | readonly string[]): Promise<void> {
    this.#again = merged(this.#again, which);
    this.#settling ??= this.#settleLoop().finally(() => {
      this.#settling = undefined;
    });
    return this.#settling;
  }

  /**
   * After a restart: a status that says `forgetting` with no forget in flight (the object went mid-op) is settled again, and an import read before statuses were stored gets
   * its status. Reads sources only; notes are read when there is something to settle.
   */
  async recover(): Promise<void> {
    if (!this.#host.ready()) {
      return;
    }
    const due = await this.#unsettled();
    for (const each of due) {
      this.#revive.add(each);
    }
    // Once per object start every status is settled again, so a settling lost with the object is repaired, and a status stored with page counts (an older server's) is made again without them.
    const first = !this.#recovered;
    this.#recovered = true;
    // What was asked while the keys were away is settled now, with what is due.
    const waited = merged(this.#waiting, due);
    this.#waiting = undefined;
    if (first) {
      await this.settle("all");
    } else if (waited === "all" || waited.size > 0) {
      await this.settle(waited === "all" ? "all" : [...waited]);
    }
  }

  /** The imports whose status a restart left stale (a forget cut off) or never made. */
  async #unsettled(): Promise<string[]> {
    const due: string[] = [];
    for (const source of await this.#imports()) {
      if (this.#forgetting.has(source.source)) {
        continue;
      }
      const stale = source.status?.phase === "forgetting";
      const missing =
        source.status === undefined && (source.state === "forgotten" || (source.extraction !== undefined && source.extraction.state !== "reading"));
      if (stale || missing) {
        due.push(source.source);
      }
    }
    return due;
  }

  async #settleLoop(): Promise<void> {
    // Yields once so `#settling` is set before anything can clear it.
    await Promise.resolve();
    while (this.#again !== undefined) {
      const which = this.#again;
      this.#again = undefined;
      try {
        await this.#inTurn(() => this.#settleNow(which));
      } catch (error) {
        this.#host.failed(error);
      }
    }
  }

  async #settleNow(which: "all" | ReadonlySet<string>): Promise<void> {
    if (!this.#host.ready()) {
      // No keys, no notes to count: asked again when they come (`recover`), not dropped.
      this.#waiting = merged(this.#waiting, which);
      return;
    }
    const sources =
      which === "all"
        ? await this.#imports()
        : (await Promise.all([...which].map((id) => this.#host.sources.get(id)))).filter((each): each is Source => each !== undefined);
    const ones = sources.filter(
      (source) =>
        source.kind === "import" &&
        !this.#forgetting.has(source.source) &&
        (source.status?.phase !== "forgetting" || this.#revive.has(source.source)) &&
        // A reading still going has its progress status, made by the reading; unless a refused forget left `forgetting` on it, which only this settling can move.
        (source.state === "forgotten" || (source.extraction !== undefined && source.extraction.state !== "reading") || this.#revive.has(source.source)),
    );
    const named = which === "all" ? "all" : [...which];
    for (const source of ones) {
      this.#revive.delete(source.source);
    }
    if (ones.length === 0) {
      await this.#followed(named);
      return;
    }
    const counts = ones.every((source) => source.state === "forgotten")
      ? new Map<string, SettledCounts>()
      : await this.#countsOf(ones.map((each) => each.source));
    const changed: string[] = [];
    for (const source of ones) {
      const status = statusFor({
        language: importLanguage(this.#host.language?.()),
        state: source.state,
        ...(source.from === undefined ? {} : { from: source.from }),
        extraction: source.extraction,
        settled: counts.get(source.source) ?? NONE,
        ...(await this.#days(source.extraction)),
        reading: source.status?.reading,
      });
      if (!same(status, source.status)) {
        await this.#host.sources.amend(source.source, { status });
        changed.push(source.source);
      }
    }
    if (changed.length > 0) {
      this.#log("import.status", { stage: "settled", imports: changed.length });
      await this.#host.tell(changed);
    }
    await this.#followed(named);
  }

  // The Journal's lines follow the stored statuses, in the same pass.
  async #followed(which: "all" | readonly string[]): Promise<void> {
    try {
      await this.#host.moved?.(which);
    } catch (error) {
      this.#host.failed(error);
    }
  }

  /** The counts the notes hold, for these sources. */
  async #countsOf(sources: readonly string[]): Promise<ReadonlyMap<string, SettledCounts>> {
    const all = importCounts(await this.#host.notes());
    return new Map(sources.map((source) => [source, all.get(source) ?? NONE]));
  }

  /** The days a status names, in the person's zone: the earliest known line's, and this year. */
  async #days(extraction: SourceExtraction | undefined): Promise<{ readonly knownDay?: string; readonly thisYear: number }> {
    const at = knownAtOf(extraction);
    const [knownDay, today] = await Promise.all([at === undefined ? undefined : this.#host.dayOf(at), this.#host.dayOf(this.#host.now())]);
    return { ...(knownDay === undefined ? {} : { knownDay }), thisYear: Number(today.slice(0, 4)) };
  }

  /** Every import, newest first. */
  async #imports(): Promise<Source[]> {
    const all: Source[] = [];
    for (let before: { readonly at: number; readonly source: string } | undefined; ; ) {
      const page = await this.#host.sources.list({ limit: PAGE, kind: "import", ...(before === undefined ? {} : { before }) });
      all.push(...page);
      const last = page.at(-1);
      if (page.length < PAGE || last === undefined) {
        return all;
      }
      before = { at: last.at, source: last.source };
    }
  }

  // A forget of this import is in flight, or its status still says so: only the forget's own outcome (`forgetDone`) or `recover` moves it off `forgetting`.
  #isForgetting(held: Source): boolean {
    return this.#forgetting.has(held.source) || (held.status?.phase === "forgetting" && !this.#revive.has(held.source));
  }

  #inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(task, task);
    this.#turn = run.catch(() => undefined);
    return run;
  }
}

const NONE = { facts: 0, again: 0 } as const satisfies SettledCounts;
