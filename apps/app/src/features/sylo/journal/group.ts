/**
 * A day's entries as the Journal draws them. A task is one row: its ending (finished, couldn't finish, stopped) is the row, and the
 * `task.started` before it is never drawn, so a task that is going is only the live row at the top of Today (JournalTab). The reads of
 * facts an older Sylo wrote (`memory.recalled`, `memory.missed`) are not drawn: a read is not something done.
 *
 * A run of the same thing done to the person's facts, one after another, is one row that says how many ("Kept 14 facts"), not a row for
 * each. An import or a sweep keeps a fact at a time, so without this a single import filled the day with identical "Kept a fact" rows.
 * Only facts kept, updated or forgotten are gathered, and only while they come close together; everything else stays a row of its own, in
 * its place. A gathered row names no single note, so it lists the facts it holds (their sheets open from the list), else opens the subject's page
 * when they share one, else Mepedia (./target.ts).
 */
import type { JournalEntry, JournalKind } from "./types";

/** The kinds a run of which reads as one row. */
const GATHERED: ReadonlySet<JournalKind> = new Set<JournalKind>(["memory.added", "memory.edited", "memory.deleted"]);

/** How far apart two entries may be and still be one run: the gap between neighbours, not the run's whole length. */
export const RUN_GAP_MS = 15 * 60 * 1000;

const same = (a: string | undefined, b: string | undefined): string | undefined => (a === b ? a : undefined);

/** A row of the one-time check of old hidden facts: a fact it gave back, or the count of more. */
const isUnhid = (e: JournalEntry): boolean => e.p?.reason === "unhid";

/**
 * Whether `next` joins the run `last` ends: the same kind of change to facts, close to its neighbour. A fact the check of old hidden facts gave back is
 * a row of its own that opens it, so the person can find each one; its count of more joins only another such count, never an edit of a fact.
 */
function joins(last: JournalEntry, next: JournalEntry): boolean {
  const named = last.ref?.note !== undefined && isUnhid(last);
  const namedNext = next.ref?.note !== undefined && isUnhid(next);
  return (
    GATHERED.has(next.kind) && next.kind === last.kind && !named && !namedNext && isUnhid(last) === isUnhid(next) && Math.abs(last.at - next.at) <= RUN_GAP_MS
  );
}

const ENDING: ReadonlySet<JournalKind> = new Set<JournalKind>(["task.finished", "task.failed", "task.stopped"]);

const NEVER_DRAWN: ReadonlySet<JournalKind> = new Set<JournalKind>(["memory.recalled", "memory.missed", "task.started"]);

/** The entries a day draws: no reads, no start of a task, and one ending a task (the newest if a run somehow ended twice). */
function drawn(entries: readonly JournalEntry[]): JournalEntry[] {
  const ended = new Set<string>();
  const out: JournalEntry[] = [];
  for (const e of entries) {
    if (NEVER_DRAWN.has(e.kind)) continue;
    const run = ENDING.has(e.kind) ? e.ref?.run : undefined;
    if (run !== undefined) {
      if (ended.has(run)) continue;
      ended.add(run);
    }
    out.push(e);
  }
  return out;
}

/** One entry for a run: the newest one's id and time, the count summed, and a subject, topic or reason only where every entry shares it. */
function merged(run: readonly JournalEntry[]): JournalEntry {
  const [first, ...rest] = run;
  if (first === undefined) throw new Error("an empty run");
  if (rest.length === 0) return first;
  let n = first.p?.n ?? 1;
  let subject = first.p?.subject;
  let topic = first.p?.topic;
  let reason = first.p?.reason;
  for (const e of rest) {
    n += e.p?.n ?? 1;
    subject = same(subject, e.p?.subject);
    topic = same(topic, e.p?.topic);
    reason = same(reason, e.p?.reason);
  }
  const p = { n, ...(subject === undefined ? {} : { subject }), ...(topic === undefined ? {} : { topic }), ...(reason === undefined ? {} : { reason }) };
  // a run of facts names no single note: the gathered row opens the subject's page or Mepedia, never one note
  const { ref: _ref, ...rest0 } = first;
  // but it keeps which facts it stands for, so a tap can list them
  const notes = run.flatMap((e) => (e.ref?.note === undefined ? [] : [e.ref.note]));
  return { ...rest0, at: Math.max(...run.map((e) => e.at)), p, ...(notes.length === 0 ? {} : { notes }) };
}

/** The entries in the order given (newest first, as the day holds them), each run of facts gathered into one. */
export function gathered(entries: readonly JournalEntry[]): JournalEntry[] {
  const out: JournalEntry[] = [];
  let run: JournalEntry[] = [];
  for (const e of drawn(entries)) {
    const last = run.at(-1);
    if (last !== undefined && joins(last, e)) {
      run.push(e);
      continue;
    }
    if (run.length > 0) out.push(merged(run));
    run = [e];
  }
  if (run.length > 0) out.push(merged(run));
  return out;
}
