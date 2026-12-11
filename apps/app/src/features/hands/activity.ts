/**
 * The activity panel's model: this Mac's log (the native host's `hands_activity`), as the panel shows it. Pure, so the grouping, the filters and
 * the words are tested (activity.test.ts).
 *
 *   const rows = activityRows(entries);                     // each entry with its app's name, its time and its verdict chip
 *   const days = byDay(filtered(rows, "asked"), now);       // Today · Yesterday · "Wed, Oct 22", newest first
 *   const live = liveRow(state);                            // "Working in Mail" · "Waiting for you" · "Paused" · none
 *
 * - An entry names its target by bundle id (or a folder in `~` form); the name and icon come from the apps this Mac chose, as `hands_state`
 *   gives them. A target no longer chosen keeps its bundle id's last word ("com.apple.Notes": Notes), never a guess at more.
 * - The verdict is the host's own outcome token: allowed (muted), you allowed, you said no, didn't answer, not allowed, stopped, failed. A token
 *   a later host adds shows no chip rather than a wrong one.
 * - Filters: All · Asked (you were asked: allowed, said no, or didn't answer) · Blocked (refused before anything ran).
 * - All lists what changed something, and anything that wasn't plainly allowed. A quiet read (see `quietRead`) that simply ran is not a row: Remote's
 *   screens read the person's Claude Code sessions, folders and models all day, six or more a minute, and a log of them hides every step that matters.
 *   The Mac still logs each one; a read that was asked, refused, stopped or failed still shows.
 */

import { t } from "@lingui/core/macro";
import { classify } from "@sylo/protocol/host/ops";
import type { ActivityEntry, HandsState } from "@/core/desktop/hands-commands";
import { dayLabel, stamp, startOfDay } from "../things/time";

import { PC_HERE } from "./here";

/** The panel's width beside Chat in the desktop window. */
export const ACTIVITY_WIDTH = 360;
/** The least the page keeps beside the panel, as beside Your Sylo's: narrower, the panel lies over the page's edge. */
const MIN_MAIN = 600;

/**
 * Where the panel sits: beside the page, which makes room for it, while the page keeps 600 past the window's sidebar (`start`, where the page
 * begins); over the page's edge otherwise, and always in a window laid out as a phone's (`start` null).
 */
export function activityPlace(windowW: number, start: number | null): "beside" | "over" {
  return start !== null && windowW - start - ACTIVITY_WIDTH >= MIN_MAIN ? "beside" : "over";
}

export const ACTIVITY_FILTERS = ["all", "asked", "blocked"] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

export const filterWords = (): Record<ActivityFilter, string> => ({ all: t`All`, asked: t`Asked`, blocked: t`Blocked` });

/** How a chip reads: muted for what simply ran, plain for what you decided, warning for what didn't happen. */
export type ChipTone = "muted" | "plain" | "warning";

const TONES = {
  allowed: "muted",
  you_allowed: "plain",
  you_said_no: "plain",
  no_answer: "warning",
  not_allowed: "warning",
  held: "plain",
  stopped: "muted",
  failed: "warning",
} as const satisfies Record<string, ChipTone>;

type Outcome = keyof typeof TONES;

const verdictWords = (): Record<Outcome, string> => ({
  allowed: t`Allowed`,
  you_allowed: t`You allowed`,
  you_said_no: t`You said no`,
  no_answer: t`Didn’t answer`,
  not_allowed: t`Not allowed`,
  held: t`Waiting for you`,
  stopped: t`Stopped`,
  failed: t`Failed`,
});

function isOutcome(token: string): token is Outcome {
  return Object.hasOwn(TONES, token);
}

const ASKED: ReadonlySet<string> = new Set<Outcome>(["you_allowed", "you_said_no", "no_answer"]);
const BLOCKED: ReadonlySet<string> = new Set<Outcome>(["not_allowed"]);

/**
 * One rule for every op, not a list of labels: a read of the person's own Claude Code (a `code_` op whose class in the device-host table is `see`) is what
 * Remote's screens poll, and changes nothing. Starts, sends, interrupts, attaches and answers are `change` or more in the same table, so they never count.
 * An op the table doesn't know (a later host's, or "") is not quiet.
 */
export function quietRead(op: string): boolean {
  return op.startsWith("code_") && classify(op)?.class === "see";
}

export type ActivityRow = {
  /** The entry's place in the log: the cursor for the page before it, and the row's key. */
  seq: number;
  at: number;
  /** "9:41 AM", in tabular figures. */
  time: string;
  label: string;
  /** The host's op, as logged: "" for a call this host doesn't run. */
  op: string;
  /** A quiet read that simply ran (see `quietRead`): not listed in All. */
  quiet: boolean;
  /** A folder in `~` form, or the bundle id's last word. */
  app: string;
  /** Always undefined: the Mac names no app icons. */
  icon: string | undefined;
  folder: boolean;
  outcome: string;
  /** Undefined for an outcome this page doesn't know. */
  chip: { word: string; tone: ChipTone } | undefined;
};

/** A bundle id's last word, as a name for an app the Mac no longer lists: "com.apple.Notes" is Notes, "com.apple.mail" is Mail. */
function lastWord(target: string): string {
  const word = target.split(".").pop() ?? "";
  return word === "" ? target : `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
}

/** Each entry as a row, in the order given (the host reads newest first). */
export function activityRows(entries: readonly ActivityEntry[]): ActivityRow[] {
  return entries.map((entry) => {
    const folder = entry.target.startsWith("~") || entry.target.startsWith("/");
    const app = folder || entry.target === "" ? entry.target : lastWord(entry.target);
    return {
      seq: entry.seq,
      at: entry.at,
      time: stamp(entry.at),
      label: entry.label,
      op: entry.op,
      quiet: entry.outcome === "allowed" && quietRead(entry.op),
      app,
      icon: undefined,
      folder,
      outcome: entry.outcome,
      chip: isOutcome(entry.outcome) ? { word: verdictWords()[entry.outcome], tone: TONES[entry.outcome] } : undefined,
    };
  });
}

/** All without the quiet reads that simply ran; Asked and Blocked keep their own rows, which a quiet read never is. */
export function filtered(rows: readonly ActivityRow[], filter: ActivityFilter): ActivityRow[] {
  if (filter === "asked") return rows.filter((row) => ASKED.has(row.outcome));
  if (filter === "blocked") return rows.filter((row) => BLOCKED.has(row.outcome));
  return rows.filter((row) => !row.quiet);
}

/** The fewest rows the panel tries to show before it stops reading older pages on its own, and the most pages it reads that way. */
export const FILL_ROWS = 12;
export const FILL_PAGES = 10;

/**
 * Whether the panel reads the next older page by itself: a page of the log can be all quiet reads, so what is left to show may be nothing while the Mac
 * holds more. It stops at `FILL_ROWS` rows, at the log's end, and after `FILL_PAGES` pages (the person's own "Show earlier" goes on from there).
 */
export function wantsOlder(shown: number, more: boolean, pulled: number): boolean {
  return more && shown < FILL_ROWS && pulled < FILL_PAGES;
}

export type ActivityDay = { key: number; title: string; rows: ActivityRow[] };

/** The rows by the day they fell on (local time), newest day first and newest first within it: "Today", "Yesterday", "Wed, Oct 22". */
export function byDay(rows: readonly ActivityRow[], now: number): ActivityDay[] {
  const days = new Map<number, ActivityRow[]>();
  for (const row of [...rows].sort((a, b) => b.at - a.at || b.seq - a.seq)) {
    const key = startOfDay(row.at);
    const day = days.get(key);
    if (day) day.push(row);
    else days.set(key, [row]);
  }
  return [...days.entries()].map(([key, dayRows]) => ({ key, title: dayLabel(key, now), rows: dayRows }));
}

/** The entries a newer read adds to those held: by sequence, newest first, none twice. */
export function merged(held: readonly ActivityEntry[], read: readonly ActivityEntry[]): ActivityEntry[] {
  const all = new Map<number, ActivityEntry>();
  for (const entry of [...held, ...read]) all.set(entry.seq, entry);
  return [...all.values()].sort((a, b) => b.seq - a.seq);
}

/** The cursor for the page of older entries: the lowest sequence held, or undefined with none. */
export function olderThan(held: readonly ActivityEntry[]): number | undefined {
  return held.length === 0 ? undefined : Math.min(...held.map((entry) => entry.seq));
}

/** The panel's top row: what is going on now, and what the person can do about it. */
export type LiveRow =
  | { kind: "working"; title: string }
  | { kind: "asking"; title: string; line: string }
  | { kind: "paused"; title: string; line: string }
  | { kind: "none" };

/** The app being worked in, by name: "Mail"; "an app" while the Mac names none. */
export function actingName(acting: string | undefined): string {
  return acting === undefined ? t`an app` : lastWord(acting);
}

/**
 * "Working in Mail" with Stop, "Waiting for you" while the Mac's own Ask is open (answered there, never here), "Paused" with Resume (which the
 * Mac confirms), or nothing while nothing runs. Pausing comes first: a paused Mac runs nothing, whatever else it last said.
 */
export function liveRow(state: Pick<HandsState, "paused" | "acting" | "asking"> | null | undefined, name: string): LiveRow {
  if (!state) return { kind: "none" };
  if (state.paused) return { kind: "paused", title: t`Paused`, line: pausedLine(name) };
  if (state.asking) return { kind: "asking", title: t`Waiting for you`, line: t`Answer in the panel on your screen.` };
  if (state.acting !== undefined) return { kind: "working", title: workingIn(actingName(state.acting)) };
  return { kind: "none" };
}

const workingIn = (app: string): string => t`Working in ${app}`;
const pausedLine = (name: string): string =>
  PC_HERE ? t`${name} does nothing on this PC until you resume.` : t`${name} does nothing on this Mac until you resume.`;

/** The empty state, for the filter shown. */
export function emptyLine(filter: ActivityFilter, name: string): string {
  if (filter === "asked") return t`Nothing asked yet.`;
  if (filter === "blocked") return t`Nothing blocked.`;
  return PC_HERE ? t`Nothing yet. What ${name} does on this PC shows here.` : t`Nothing yet. What ${name} does on this Mac shows here.`;
}

/** Said where the log couldn't be read. */
export function unreadLine(): string {
  return PC_HERE ? t`This PC’s activity couldn’t be read.` : t`This Mac’s activity couldn’t be read.`;
}
