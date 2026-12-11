/**
 * A task's activity, as the person reads it by default instead of the transcript. Pure: a task (./task.ts) goes in, rows, a head and a details card come out, so every row
 * and every caption is tested without a screen.
 *
 *   const rows = activitiesOf(task.steps);   // what it did, as plain rows (./milestones.ts merges them for the Activity section)
 *   const head = headOf(task);           // the head: one line (what it is doing now, or what it found) and, once it is over, its short account
 *   const details = detailsOf(task);     // the card: what blocks it, and what it recorded to come next and to note
 *
 * Everything shown is what the run recorded, as recorded. A row's mark is the step's own `kind` and its site the step's own `site` (client protocol, rule
 * 635); its words are the step's label with one thing taken off, a leading first-person subject (`rowWords`): no tense is changed and no word is looked
 * up, so a row is never a sentence the app made up. How long a row took is the time to the next step. The conversation moments are the run's own record
 * (./thread.ts). The card reads structured fields only, never the worker's closing prose; the head's short account is the task's own words as written (its debrief, else
 * the first paragraph of what it sent), never parsed for parts. The full words stay one press away, in the transcript.
 */
import { plainLine } from "../../fx/markdown";
import { addsBeyond, headWords } from "./head-words";
import { isMessage, type Task, type TaskStep, type TaskStepKind } from "./task";

/** What a row is about: the mark it carries, which is the step's own kind (`other` when the record gave it none). */
export type ActivityKind = Exclude<TaskStepKind, "steer" | "told"> | "other";

/** One thing it did, as one plain row. */
export type Activity = {
  readonly id: string;
  readonly kind: ActivityKind;
  /** The step's words as it recorded them, less a leading "I": "Searching the web for “standing desks”", "Reading booking.com". */
  readonly text: string;
  /** One more plain line the run kept about the step, when it kept one. */
  readonly detail?: string;
  readonly at: number;
  readonly state: TaskStep["state"];
  /** How long it took, from this step to the next one that was not words said to the run; none for the last, which has no end of its own, and for a step still going. */
  readonly took?: number;
  /** The host the step was at, when the record says one. */
  readonly site?: string;
};

/** Who a conversation moment is from, as the row says it. `back`: what the task wrote to the chat. */
export type MomentFrom = "brief" | "you" | "sylo" | "back";

/**
 * A step's words with its first-person subject taken off, and nothing else: "I'm reading booking.com" is "Reading booking.com", "I opened TAP's baggage
 * page" is "Opened TAP's baggage page". The subject is the leading "I'm", "I am" or "I"; the next letter is capitalised. No tense is changed, no word is
 * looked up and no other word is touched, so what is shown is always what the run recorded. Words someone said to the run (a steer, what Sylo passed on)
 * are theirs and are never changed. This is the one way the app speaks a step: the timeline, a folded caption, the line under the title and the transcript.
 */
export function rowWords(step: { readonly label: string; readonly kind?: TaskStepKind | undefined }): string {
  const flat = plainLine(step.label).trim().replace(/\s+/g, " ");
  if (step.kind === "steer" || step.kind === "told") return flat;
  const rest = flat.replace(/^I(?:['’]m|\s+am)?\s+(?=\S)/, "");
  return rest === "" ? rest : `${rest[0]?.toUpperCase()}${rest.slice(1)}`;
}

/** The steps of a task as rows, oldest first, each with how long it took (to the next step that is not words said to the run). */
export function activitiesOf(steps: readonly TaskStep[], endedAt?: number): Activity[] {
  const did = steps.filter((s) => !isMessage(s));
  return did.map((s, i) => {
    const next = did[i + 1]?.at ?? (s.state === "running" ? undefined : endedAt);
    const kind: ActivityKind = s.kind === undefined || s.kind === "steer" || s.kind === "told" ? "other" : s.kind;
    // a step that is the person's own hand (a hold on the browser) has no time of the run's to say
    const took = next === undefined || next < s.at || s.state === "running" || kind === "hand" ? undefined : next - s.at;
    return {
      id: s.id,
      kind,
      text: rowWords(s),
      ...(s.detail === undefined ? null : { detail: s.detail }),
      at: s.at,
      state: s.state,
      ...(took === undefined ? null : { took }),
      ...(s.site === undefined ? null : { site: s.site }),
    };
  });
}

// ───────────────────────────────────────── the head

/** What the details card says: only the lists the task has. A list it has none of is empty, and the card leaves its part out. */
export type Details = {
  /** What stops it: the steps the record says did not work, with their second line. */
  readonly blockers: readonly string[];
  /** What the run recorded to come next, when it recorded any. */
  readonly next: readonly string[];
  /** What the run recorded for the person to know, when it recorded any. */
  readonly notes: readonly string[];
};

/**
 * What stopped a task that ended failed: the steps the record gives as failed (`state: failed`), the last two, with the second line the run kept ("Saturday
 * at 9:00 shows no tables. The page says no tables are available."). A step the person's Stop cut short is `declined`, never a blocker.
 */
function troubleOf(task: Task): string[] {
  const failed = task.steps.filter((s) => !isMessage(s) && s.state === "failed").slice(-2);
  return failed.map((s) => `${rowWords(s)}${s.detail === undefined ? "" : `. ${s.detail}`}`.replace(/\.\.$/, "."));
}

/**
 * The details card of a task, from its structured fields only (nothing in them is read out of the worker's closing prose): what blocks it, what
 * comes next and what it noted. What it was asked is the timeline's first row, and what it found is the head's (`headOf`), so neither is said twice.
 */
export function detailsOf(task: Task): Details {
  const ended = task.status === "failed" || task.status === "stopped";
  return { blockers: ended ? troubleOf(task) : [], next: task.next ?? [], notes: task.notes ?? [] };
}

/** The words under a task's title, as Sylo RS has them: one line, then once it is over a short account of it. */
export type Head = {
  /** While it works or waits, what it is doing now; once it is over, the one line of what it found (rule 634), when it said one. */
  readonly line?: string;
  /** The line is what it is doing now, which changes as it works (the screen reader is told of each change), not what it found. */
  readonly live: boolean;
  /** Once it is over, a short paragraph: its own first-person account whole (rule 874, one plain paragraph), else the first paragraph of what it sent. */
  readonly summary?: string;
  /** The paragraph is its own account, which is said nowhere else: the screen never cuts it. */
  readonly whole?: true;
};

/** The head's words (./TaskHeader.tsx): the one place the outcome line and the short summary of a task are chosen. What it was asked is never one of them. */
export function headOf(task: Task): Head {
  if (task.status === "running" || task.status === "queued" || task.status === "needs") {
    const live = liveLine(task);
    return live === undefined ? { live: false } : { line: live, live: true };
  }
  // ended: the one shared derivation (./head-words.ts), so every source of the task says the same words
  const { line, summary, whole } = headWords({ summary: task.summary, debrief: task.debrief, closing: task.closing ?? task.result });
  // a paragraph that only says the line again, in other words or inside them, is not shown beside it
  const shown = summary !== undefined && (line === undefined || addsBeyond(summary, [line])) ? summary : undefined;
  return {
    ...(line === undefined ? null : { line }),
    live: false,
    ...(shown === undefined ? null : { summary: shown }),
    ...(shown !== undefined && whole === true ? { whole } : null),
  };
}

/** The line under the title of a task that is at work or waits: what it is doing now, in the words it recorded less a leading "I" ("Comparing baggage fees on the two nonstops"). */
export function liveLine(task: Pick<Task, "status" | "now">): string | undefined {
  if (task.status !== "running" && task.status !== "queued" && task.status !== "needs") return undefined;
  const now = task.now.trim();
  return now === "" ? undefined : rowWords({ label: now });
}

/** How often the sheet's clock ticks: every second while the task is going (its "Running for 11 min"), every 30 seconds otherwise. */
export const tickEvery = (live: boolean): number => (live ? 1000 : 30_000);
