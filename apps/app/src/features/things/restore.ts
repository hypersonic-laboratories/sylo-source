/**
 * Finished tasks, read back from what your Sylo keeps: the journal says which runs ended (client protocol, rules 312 to 316) and a run's
 * sealed record says the rest (rule 322: its title, chat, steps, how and when it ended). The sync names the ends of the latest 64 runs but a
 * client never shows a run it only hears end (rule 154), so a restarted app would know none of them: no chip in the chat, nothing under
 * Done. This reads them back newest first, a batch when a connection syncs and a batch more whenever Done is asked for more, and hands each
 * to the run book (./runs.ts `restored`).
 *
 *   const history = pastHistory(reads, held, add, alive)   // run-link.ts
 *   await history.load();                                  // the first batch, then each "Show more"
 *   pastHistory(reads, held, add, alive, since).load()     // a re-sync: only what ended after `since`, never further back
 *
 * Pure but for the reads it is given. Reads go one at a time and the newest first, `BATCH` runs at most per load, so a busy account stays
 * well under the server's limit on reads (rule 150) and the Journal screen's own reads are never starved; a `busy` answer ends the batch.
 */
import type { DayEntries, JournalEntry, JournalPage, RunDetail } from "../sylo/journal/types";
import { JournalRefusal } from "../sylo/journal/types";
import type { PastRun } from "./runs";

/** The two reads of the journal this needs (features/sylo/journal/live.ts has both). */
export type PastReads = {
  /** The newest seven days of the journal, or the seven before `before` (a day): the entries of the newest day only when the server calls it today (rule 320). */
  readonly list: (before?: string) => Promise<JournalPage>;
  /** One day's entries, newest first. */
  readonly day: (day: string) => Promise<DayEntries>;
  /** What one run did. */
  readonly run: (runId: string) => Promise<RunDetail>;
};

/** The most runs read back at a time: the newest finished, and again as many for each "Show more" in Done. */
export const BATCH = 20;

/** The most pages of the journal one batch walks to find its runs, so a long quiet stretch never reads the whole history at once. */
const MAX_PAGES = 6;

const ENDS: ReadonlySet<string> = new Set(["task.finished", "task.failed", "task.stopped"]);

/** The runs the journal's `entries` say ended at or after `since`, newest first, each once. */
export function endedSince(entries: readonly JournalEntry[], since: number): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of [...entries].sort((a, b) => b.at - a.at)) {
    const id = entry.ref?.run;
    if (ENDS.has(entry.kind) && id !== undefined && entry.at >= since && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/** A run's record as the book keeps a run that ended; nothing for one with no ending (it is still going, or the record is partial). */
export function pastRun(detail: RunDetail): PastRun | undefined {
  if (detail.outcome === undefined || detail.endedAt === undefined) return undefined;
  return {
    runId: detail.runId,
    title: detail.title,
    startedAt: detail.startedAt,
    outcome: detail.outcome,
    endedAt: detail.endedAt,
    thread: detail.thread,
    brief: detail.brief,
    steps: detail.steps.map((step) => ({
      stepId: step.id,
      state: step.state,
      label: step.label,
      at: step.at,
      ...(step.kind === undefined ? {} : { kind: step.kind }),
      ...(step.site === undefined ? {} : { site: step.site }),
      // the whole of a message the task wrote, and a step's second line: a restored task closes with the same words as one heard live (rule 849)
      ...(step.words === undefined ? {} : { words: step.words }),
      ...(step.detail === undefined ? {} : { detail: step.detail }),
    })),
    summary: detail.summary,
    debrief: detail.debrief,
    sparks: detail.sparks,
    parent: detail.parent,
    turn: detail.turn,
    opener: detail.opener,
    kind: detail.kind,
    emoji: detail.emoji,
    source: detail.source,
    site: lastSiteOf(detail.steps),
  };
}

/**
 * The site a run's page was last on, as its record's steps name it: a browser task's own, the sites it reached (a moment `m<n>` it wrote as its
 * page got there, `visit-<n>` the server works out from the record for a site no step names), the newest by when; else the newest step that names one.
 */
export function lastSiteOf(steps: readonly { readonly id: string; readonly site?: string | undefined; readonly at: number }[]): string | undefined {
  const pages = steps.filter((step) => /^(?:visit-|m)\d+$/.test(step.id) && step.site !== undefined);
  const last = (pages.length > 0 ? pages : steps.filter((step) => step.site !== undefined)).reduce<(typeof steps)[number] | undefined>(
    (a, b) => (a === undefined || b.at >= a.at ? b : a),
    undefined,
  );
  return last?.site;
}

/** What Done knows of the finished tasks it has not shown yet. */
export type PastHistory = {
  /** There are finished tasks this has not read back: now or after reading further pages of the journal. */
  more: () => boolean;
  /** Reads the next `BATCH` back, newest first, one at a time, giving each to `add` as it arrives. Never throws. */
  load: () => Promise<void>;
  /** A load has read the journal: its first batch is in (or the journal held none). False while that has failed or not yet been tried. */
  loaded: () => boolean;
};

/**
 * Reads back every finished task, newest first, a batch at a time (Done lists them all, today's first): the first batch when a connection
 * syncs, the next each time the person asks for more. A batch walks the journal's pages (seven days each, a page named by the oldest day of
 * the one before) only as far as it needs, so a busy server (rule 150) is never asked for the whole history. `held` says which runs the book
 * has; `alive` whether the link is still the session's: nothing is added after it ends. A `busy` answer ends the batch and leaves the rest for
 * the next ask. Nothing here logs: titles and steps are the person's.
 *
 * With `since` (a time) it is a refresh instead, for a connection that syncs again: it reads what ended after `since` that the book lacks,
 * all of it, and goes no further back, so a re-sync keeps Done as far back as the person has read it and never reads on by itself.
 */
export function pastHistory(
  reads: PastReads,
  held: () => ReadonlySet<string>,
  add: (past: PastRun) => void,
  alive: () => boolean,
  since?: number,
): PastHistory {
  // run ids found in the journal and not read yet, newest first; and where the next page of days starts
  let queue: string[] = [];
  const seen = new Set<string>();
  let before: string | undefined;
  let exhausted = false;
  let loading = false;
  let read = false;

  const fill = async () => {
    for (let pages = 0; (since !== undefined || queue.length < BATCH) && !exhausted && pages < MAX_PAGES; pages++) {
      const page = await reads.list(before);
      const entries: JournalEntry[] = [];
      for (const day of page.days) {
        if (day.count === 0) continue;
        entries.push(...(day.entries ?? (await reads.day(day.day)).entries));
      }
      for (const id of endedSince(entries, since ?? 0)) {
        if (!seen.has(id) && !held().has(id)) {
          seen.add(id);
          queue.push(id);
        }
      }
      const oldest = page.days.at(-1)?.day;
      // a refresh has reached what the book already holds once the page names an end from before `since`
      const reached = since !== undefined && entries.some((entry) => ENDS.has(entry.kind) && entry.at < since);
      if (!page.more || oldest === undefined || reached) exhausted = true;
      else before = oldest;
    }
  };

  return {
    more: () => queue.length > 0 || !exhausted,
    loaded: () => read,
    load: async () => {
      if (loading) return;
      loading = true;
      try {
        await fill();
        read = true;
        const batch = since === undefined ? queue.slice(0, BATCH) : queue;
        queue = queue.slice(batch.length);
        // read first, add together: each add is a change of the thread's chips, and twenty of them one by one are twenty redraws of a chat
        // the person is already looking at
        const fetched: PastRun[] = [];
        const addRead = () => {
          if (!alive()) return;
          for (const past of fetched.splice(0)) if (!held().has(past.runId)) add(past);
        };
        try {
          for (const [at, id] of batch.entries()) {
            if (!alive()) return;
            // the run may have been heard to end while the reads went on
            if (held().has(id)) continue;
            try {
              const past = pastRun(await reads.run(id));
              if (past !== undefined) fetched.push(past);
            } catch (error) {
              // a run the server has no record of is skipped; a busy server, no keys or no connection ends the batch (the rest stays for the next ask)
              if (!(error instanceof JournalRefusal) || error.why === "unknown" || error.why === "unavailable") continue;
              queue = [...batch.slice(at), ...queue];
              return;
            }
          }
        } finally {
          addRead();
        }
      } catch {
        // the journal could not be read now: the app shows what it heard, as before
      } finally {
        loading = false;
      }
    },
  };
}
