// What an import brought, said once for every place that counts it (docs/architecture/journal.md, "What stays live"): the facts that exist now, are not
// faded, and were first learned from the import's source. `extraction.facts` counts writes while a reading goes (a replacement, a fact a merge archived later),
// so it is progress and never the answer; this is. The counts are made here and nowhere else (`importCounts`), by the one `ImportStatusDesk`, which stores the status
// every screen, the Journal's line and Sylo's end message read; this file runs an import's end (`endImport`): its reading and status written, its message told, its
// line said. Pure but for the host it is given: no storage, no keys. Every word is fixed copy made from counts; nothing a person pasted reaches it.

import { importEndOfLines, importEndOfStatus, importEndText } from "@sylo/loop/onboarding";
import type { ImportOrigin, SourceExtraction, SourceState, SourceStatus } from "@sylo/loop/sources";
import type { SettledCounts } from "./import-status-words.ts";

/** What of a note the count reads: whether it was archived and where it was learned, the first citation being the source that made it. */
interface Counted {
  readonly faded?: boolean;
  readonly sources?: readonly { readonly source: string }[];
}

/** The facts an import brought: notes that exist, are not `faded`, and whose first citation is `source`. */
export function importBrought(notes: readonly Counted[], source: string): number {
  let brought = 0;
  for (const note of notes) {
    if (note.faded !== true && note.sources?.[0]?.source === source) {
      brought += 1;
    }
  }
  return brought;
}

/**
 * What the notes hold for every source that cites them, at once: `facts` is `importBrought`, `again` the notes that cite the source but were first learned from
 * another (kept from earlier). Pages are not counted: no screen shows them.
 */
export function importCounts(notes: readonly Counted[]): ReadonlyMap<string, SettledCounts> {
  const counts = new Map<string, Tally>();
  for (const note of notes) {
    const [first, ...rest] = note.faded === true ? [] : (note.sources ?? []);
    if (first === undefined) {
      continue;
    }
    // Each note that is not faded counts for the source it was first learned from, and as said again for every other source that cites it.
    tallyOf(counts, first.source).facts += 1;
    for (const later of new Set(rest.map((each) => each.source))) {
      if (later !== first.source) {
        tallyOf(counts, later).again += 1;
      }
    }
  }
  return counts;
}

interface Tally {
  facts: number;
  again: number;
}

function tallyOf(counts: Map<string, Tally>, source: string): Tally {
  const kept = counts.get(source) ?? { facts: 0, again: 0 };
  counts.set(source, kept);
  return kept;
}

/** What of an import's source the words are made from: its state, origin, reading and, when forgotten, the time it was; and the status the desk stored. */
export interface HeldImport {
  readonly state?: SourceState;
  readonly from?: ImportOrigin;
  readonly extraction?: SourceExtraction;
  readonly status?: SourceStatus;
  readonly deletedAt?: number;
}

/** The local day of a time in the person's zone, as `YYYY-MM-DD`. */
export type DayOf = (at: number) => Promise<string>;

/** The phases that say an import is done, by what came of it: the ones that have a line in the Journal. */
const DONE_PHASES: readonly SourceStatus["phase"][] = ["brought", "nothing_new", "in_forgotten", "none_kept", "already_there", "not_about_you"] as const;

/** Whether a status says an import is done (not going, not stopped, not forgotten or being forgotten). */
export function isDoneStatus(status: SourceStatus | undefined): status is SourceStatus {
  return status !== undefined && DONE_PHASES.includes(status.phase);
}

/** What the desk writes the line from: the run and the source that ended, and the status the source stores. */
export interface ImportWrite {
  readonly runId: string;
  readonly source: string;
  readonly status: SourceStatus;
}

/**
 * How a reading that ended before it finished its first part ended, as its stored status says (`stoppedStatus`): `failed` where it could not be read, `stopped` where it was
 * stopped (the person's stop, or an allowance with Carry on left). Beat 9 keeps it, so it is said right when the object lost Sylo's words.
 */
export type UnreadEnd = "failed" | "stopped";

/** What became of telling the guided start and Sylo's message (`OnboardingDesk.importEnded`): said, left to beat 9, nothing owed to say, or not yet (no keys). */
export type ImportTold = "said" | "beat" | "none" | "owed";

/** What the seam below asks of the object. */
export interface ImportEndHost {
  /** Whether what an end reads and writes can be had now: the notes, the sources and the Journal need the keys. */
  readonly ready: () => boolean;
  /** Whether an error is the keys being gone mid-read (`SealedStoreLocked`): the end is owed again, not lost. */
  readonly locked: (error: unknown) => boolean;
  /** The end's reading and its settled status, written together by the status desk; the status as stored, or undefined for a source that is gone. */
  readonly write: (end: {
    readonly source: string;
    readonly extraction: SourceExtraction;
    readonly began?: number;
    readonly ended: number;
  }) => Promise<SourceStatus | undefined>;
  /** The language Sylo's words for the end are said in (`ko`), where the person's app has one and the mode keeps it (lab only); none says them in English. */
  readonly language?: () => string | undefined;
  /** The status the source stores now. */
  readonly status: (source: string) => Promise<SourceStatus | undefined>;
  /**
   * The count the guided start's message says (the same stored status the Journal line and every screen read), and Sylo's own words for how it ended, where it ended
   * done or failed (`importEndText`): said once for the run, by the guided start's beat 9 when that is waiting on it. Says what became of it; `owed` leaves the end owed.
   */
  readonly told: (end: { readonly brought: number; readonly said?: string; readonly source?: string; readonly unread?: UnreadEnd }) => Promise<ImportTold>;
  readonly line: (line: ImportWrite) => Promise<"written" | "full" | "unavailable">;
}

/** How far an end got: `done` when nothing is owed of it, else `told` and `written` say what was already dealt with, so a run again does not do it twice. */
export interface ImportEndProgress {
  readonly done: boolean;
  readonly told: boolean;
  /** The end's reading and status are stored. */
  readonly written: boolean;
  /** What failed, where it was not the keys going: reported by the one that runs it, the end still owed. */
  readonly error?: unknown;
}

interface Ended {
  readonly runId: string;
  readonly source?: string;
  readonly kept: number;
  readonly read: number;
  readonly failed: boolean;
  /** The end's reading, as the source is to keep it; absent for a task's lines and for an end owed before the extraction was part of it. */
  readonly extraction?: SourceExtraction;
  /** The reading's first begin, and the time of this end. */
  readonly began?: number;
  readonly at: number;
  /** Sylo's message was dealt with already by an earlier run of this end. */
  readonly told?: boolean;
  /** The extraction and status were written already by an earlier run of this end. */
  readonly written?: boolean;
}

/** Sylo's words for an import's end, from the status stored for it (a task's lines have none: what it kept is the answer). */
function wordsOf(ended: Ended, status: SourceStatus | undefined, language: string | undefined): string | undefined {
  if (ended.source === undefined) {
    return importEndText(importEndOfLines(ended.kept, ended.read, ended.failed), language);
  }
  // A source that is gone, forgotten or being forgotten has nothing to say of how its reading ended, whether it failed or not.
  if (status === undefined || status.phase === "forgotten" || status.phase === "forgetting") {
    return undefined;
  }
  return ended.failed
    ? importEndText(importEndOfLines(status.counts?.facts ?? ended.kept, ended.read, true), language)
    : importEndText(importEndOfStatus(status), language);
}

/**
 * An import ended. Its reading and the status that tells it are written together (`ImportStatusDesk.end`) unless an earlier run of this end did; the number Sylo's
 * message says, the Journal's line and every screen are that one stored status. `kept` is what the reading wrote (a number of writes, so it is only the answer where
 * there is no source to count, a task's lines) and `read` what it found, kept already or not. No model is asked, and no word the person brought in is read.
 *
 * An end is owed until it is written, said and lined (docs/architecture/journal.md, "An import's end is owed"): with no keys, or keys that go in the middle, nothing
 * more is done and `done` is false, to be run again when they return at the first step not done; the message is told once (`ended.told`), however often the rest is run
 * again. What the reading changed in the facts of other imports is not this end's to tell: each step of the reading was told as it was made (`NotesDesk`), which settled
 * the status of every import it touched.
 */
export async function endImport(host: ImportEndHost, ended: Ended): Promise<ImportEndProgress> {
  const progress = { told: ended.told === true, written: ended.written !== false };
  if (!host.ready()) {
    return { done: false, ...progress };
  }
  try {
    const status = await storedStatus(host, ended, progress);
    // A forget of this import is in flight: its outcome decides what there is to say (nothing if it goes through, the end if it is refused), so the end stays owed.
    if (status?.phase === "forgetting") {
      return { done: false, ...progress };
    }
    if (!progress.told) {
      if ((await tellEnd(host, ended, status)) === "owed") {
        return { done: false, ...progress };
      }
      progress.told = true;
    }
    if ((await lineEnd(host, ended, status)) === "unavailable") {
      return { done: false, ...progress };
    }
  } catch (error) {
    if (host.locked(error)) {
      return { done: false, ...progress };
    }
    // A failure that is not the keys keeps the end owed just as the keys going does: only a message said, or deliberately not owed, clears it.
    return { done: false, ...progress, error };
  }
  return { done: true, ...progress };
}

// The end's first step: its reading and settled status written together, unless an earlier run did; and the status the source stores. `progress.written` is set the moment it is.
async function storedStatus(host: ImportEndHost, ended: Ended, progress: { written: boolean }): Promise<SourceStatus | undefined> {
  if (ended.source === undefined) {
    return undefined;
  }
  if (progress.written || ended.extraction === undefined) {
    return host.status(ended.source);
  }
  const status = await host.write({
    source: ended.source,
    extraction: ended.extraction,
    ...(ended.began === undefined ? {} : { began: ended.began }),
    ended: ended.at,
  });
  progress.written = true;
  return status;
}

// Sylo's message from the stored status (or from what a task's lines kept), once for the run.
function tellEnd(host: ImportEndHost, ended: Ended, status: SourceStatus | undefined): Promise<ImportTold> {
  const said = wordsOf(ended, status, host.language?.());
  const unread = unreadOf(ended, status);
  return host.told({
    brought: status?.counts?.facts ?? ended.kept,
    ...(said === undefined ? {} : { said }),
    ...(ended.source === undefined ? {} : { source: ended.source }),
    ...(unread === undefined ? {} : { unread }),
  });
}

// A reading stopped short before its first chunk, as the status stored for it tells it; nothing for any other end.
function unreadOf(ended: Ended, status: SourceStatus | undefined): UnreadEnd | undefined {
  if (ended.extraction?.state !== "stopped" || ended.extraction.done !== 0) {
    return undefined;
  }
  return status?.phase === "failed" || status?.phase === "stopped" ? status.phase : undefined;
}

// The Journal's line from the stored status, for an import that ended done; nothing for any other end.
async function lineEnd(host: ImportEndHost, ended: Ended, status: SourceStatus | undefined): Promise<"written" | "full" | "unavailable"> {
  return ended.source !== undefined && isDoneStatus(status) ? host.line({ runId: ended.runId, source: ended.source, status }) : "written";
}
