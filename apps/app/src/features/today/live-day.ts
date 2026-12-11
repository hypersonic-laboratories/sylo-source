/**
 * A signed-in build's day, for the designed Today: what your Sylo really did since midnight, what it is doing now, and what it will do
 * before the day ends, from what this device has heard of it. Pure: plain facts in (./live.ts gathers them from the run book, the chat,
 * the routines core, the receipts under replies and the sticker book), the same `Day` the sample draws out (./day.ts), so the timeline
 * never asks which build it is in.
 *
 *   const day = liveDay(facts)          // earlier · now · later, every row a "moment"
 *   const ahead = liveComingUp(facts)   // the next six days: each routine's next time after today
 *
 * Only what the app truly has is said (the owner: never a fake calendar):
 *  - earlier   background runs that ended today (done, stopped, didn't finish, or ended out of sight), the notes your Sylo kept and the
 *              pages it wrote in a reply today (one row per reply, said once), and the stickers earned today. A receipt taken back
 *              (a note removed, an article removed) is no longer a thing done.
 *  - now       the turn running in the conversation, and the background runs still going (a run waiting on you is in Needs you, not here)
 *  - later     each routine's next time, while it is still today and the routine runs (a paused one, one being stopped, or every routine
 *              while background work is held, has no next time)
 * No calendar is connected, so there are no events and no all-day items: an empty `allDay`, always.
 */

import { plural, t } from "@lingui/core/macro";

import { titleWords, washedTitle } from "../../fx/plain-title";
import { pageReceiptTitle } from "../chat/noted/page-words";
import { dayAt, startOfDay } from "../things/time";
import type { AgendaItem } from "./agenda";
import type { Day, DayRow } from "./day";

/** Where a moment leads when it is pressed: a run's page in Things, a chat, a page in Mepedia, Mepedia, or a section of Your Sylo. */
export type MomentOpen =
  | { readonly to: "thing"; readonly id: string }
  | { readonly to: "chat"; readonly thread: string | null }
  | { readonly to: "page"; readonly title: string | undefined; readonly address: string | undefined }
  | { readonly to: "mepedia" }
  | { readonly to: "routine"; readonly id: string }
  | { readonly to: "sylo"; readonly section: "stickers"; readonly sticker?: string };

/** The mark a moment wears on the rail. */
export type MomentMark = "done" | "stopped" | "failed" | "ended" | "on" | "routine" | "note" | "page" | "sticker";

/** A run as the day reads it (the run book's, ./things/runs.ts). */
export type DayRun = {
  readonly runId: string;
  readonly title: string;
  readonly thread: string | null;
  /** The chat it belongs to, by name ("Main chat", a side chat's title). */
  readonly chat: string;
  readonly label?: string;
};

export type LiveFacts = {
  readonly now: number;
  /** Background runs still going, in the order your Sylo announced them. */
  readonly running: readonly DayRun[];
  /** Background runs that ended while the app was open, with how and when. */
  readonly ended: readonly (DayRun & { readonly ending: "done" | "stopped" | "failed" | "unseen"; readonly endedAt: number })[];
  /** The conversation's turn, while one runs: what it is doing in a few words, and the chat it is in. */
  readonly turn: { readonly label: string; readonly thread: string | null } | null;
  /** The routines your Sylo lists. */
  readonly routines: readonly {
    readonly id: string;
    readonly title?: string;
    /** When it runs, in words ("Every weekday at 8:00 AM"). */
    readonly when: string;
    /** Its next time, while it runs. */
    readonly next?: number;
    readonly state: "active" | "paused" | "stopping";
    /** This device is stopping it. */
    readonly isRemoving?: boolean;
  }[];
  /** Background work is held: none of the person's devices was used for days, so no routine runs until one is (client protocol, rule 118). */
  readonly routinesHeld: boolean;
  /** Replies of your Sylo's that kept notes or wrote pages, each with when it finished. */
  readonly replies: readonly {
    readonly id: string;
    readonly at: number;
    readonly thread: string | null;
    readonly notes: readonly { readonly what: "added" | "changed" | "forgot"; readonly standing: string; readonly about?: string }[];
    readonly pages: readonly {
      readonly change: "made" | "written" | "forgotten";
      readonly standing: string;
      readonly title?: string;
      readonly address?: string;
    }[];
  }[];
  /** Stickers your Sylo awarded, with their names. */
  readonly stickers: readonly { readonly id: string; readonly at: number; readonly name: string }[];
};

/** Every row a live day draws: a moment. */
export type MomentRow = Extract<DayRow, { kind: "moment" }>;

/** How a run ended, in words under its title; a run that finished says nothing more (its mark says done). */
const endingOf = (ending: LiveFacts["ended"][number]["ending"]): { mark: MomentMark; words: string | null } => {
  switch (ending) {
    case "done":
      return { mark: "done", words: null };
    case "stopped":
      return { mark: "stopped", words: t`Stopped` };
    case "failed":
      return { mark: "failed", words: t`Didn’t finish` };
    case "unseen":
      return { mark: "ended", words: t`Ended` };
  }
};

/** A note or a page receipt taken back since: the thing it was a receipt of is no longer done. */
const TAKEN_BACK = new Set(["removed", "undone"]);

/** What one reply did to the person's facts, said once: "Kept a fact, changed two and forgot one". The first clause names the facts, the others only the count. */
const keptLead = (n: number): string =>
  plural(n, {
    1: "Kept a fact",
    2: "Kept two facts",
    3: "Kept three facts",
    4: "Kept four facts",
    5: "Kept five facts",
    6: "Kept six facts",
    7: "Kept seven facts",
    8: "Kept eight facts",
    9: "Kept nine facts",
    other: "Kept # facts",
  });
const changedLead = (n: number): string =>
  plural(n, {
    1: "Changed a fact",
    2: "Changed two facts",
    3: "Changed three facts",
    4: "Changed four facts",
    5: "Changed five facts",
    6: "Changed six facts",
    7: "Changed seven facts",
    8: "Changed eight facts",
    9: "Changed nine facts",
    other: "Changed # facts",
  });
const forgotLead = (n: number): string =>
  plural(n, {
    1: "Forgot a fact",
    2: "Forgot two facts",
    3: "Forgot three facts",
    4: "Forgot four facts",
    5: "Forgot five facts",
    6: "Forgot six facts",
    7: "Forgot seven facts",
    8: "Forgot eight facts",
    9: "Forgot nine facts",
    other: "Forgot # facts",
  });
const changedMore = (n: number): string =>
  plural(n, {
    1: "changed one",
    2: "changed two",
    3: "changed three",
    4: "changed four",
    5: "changed five",
    6: "changed six",
    7: "changed seven",
    8: "changed eight",
    9: "changed nine",
    other: "changed #",
  });
const forgotMore = (n: number): string =>
  plural(n, {
    1: "forgot one",
    2: "forgot two",
    3: "forgot three",
    4: "forgot four",
    5: "forgot five",
    6: "forgot six",
    7: "forgot seven",
    8: "forgot eight",
    9: "forgot nine",
    other: "forgot #",
  });

/** "Kept two facts", "Kept a fact and changed one", "Forgot a fact": what one reply did to the person's facts, said once. */
export function notedWords(counts: { readonly added: number; readonly changed: number; readonly forgot: number }): string | null {
  const parts: string[] = [];
  if (counts.added) parts.push(keptLead(counts.added));
  if (counts.changed) parts.push(parts.length ? changedMore(counts.changed) : changedLead(counts.changed));
  if (counts.forgot) parts.push(parts.length ? forgotMore(counts.forgot) : forgotLead(counts.forgot));
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  const first = parts.slice(0, -1).join(", ");
  const last = parts[parts.length - 1];
  return t`${first} and ${last}`;
}

const earned = (name: string) => t`Earned “${name}”`;

export function liveDay(facts: LiveFacts): Day {
  const { now } = facts;
  const start = startOfDay(now);
  // the next midnight, not 24 hours on: a day the clocks change is 23 or 25 hours long
  const end = dayAt(now, 1, 0);
  const today = (at: number) => at >= start && at <= now;
  const earlier: MomentRow[] = [];
  const later: MomentRow[] = [];
  const doing: MomentRow[] = [];

  for (const run of facts.ended) {
    if (!today(run.endedAt)) continue;
    const ending = endingOf(run.ending);
    // a side chat's run says which chat it was in; the main chat's needs no name
    const sub = [ending.words, run.thread === null ? null : run.chat].filter(Boolean).join(" · ");
    earlier.push({
      kind: "moment",
      id: `run-${run.runId}`,
      at: run.endedAt,
      mark: ending.mark,
      title: titleWords(run.title),
      ...(sub ? { sub } : null),
      open: { to: "thing", id: run.runId },
    });
  }

  for (const reply of facts.replies) {
    if (!today(reply.at)) continue;
    const kept = reply.notes.filter((n) => !TAKEN_BACK.has(n.standing));
    const counts = { added: 0, changed: 0, forgot: 0 };
    for (const n of kept) counts[n.what] += 1;
    const said = notedWords(counts);
    if (said) {
      // who or what the notes are about, when they say (the first one named)
      const about = kept.find((n) => n.about)?.about;
      earlier.push({
        kind: "moment",
        id: `noted-${reply.id}`,
        at: reply.at,
        mark: "note",
        title: said,
        sub: about ? t`About ${about}` : t`In Mepedia`,
        open: { to: "mepedia" },
      });
    }
    for (const [i, page] of reply.pages.entries()) {
      if (TAKEN_BACK.has(page.standing)) continue;
      earlier.push({
        kind: "moment",
        id: `paged-${reply.id}-${i}`,
        at: reply.at,
        mark: "page",
        title: pageReceiptTitle(page),
        sub: t`In Mepedia`,
        open: page.change === "forgotten" ? { to: "mepedia" } : { to: "page", title: page.title, address: page.address },
      });
    }
  }

  for (const sticker of facts.stickers) {
    if (!today(sticker.at)) continue;
    earlier.push({
      kind: "moment",
      id: `sticker-${sticker.id}`,
      at: sticker.at,
      mark: "sticker",
      title: earned(sticker.name.replace(/[.!]$/, "")),
      sub: t`A new sticker`,
      open: { to: "sylo", section: "stickers", sticker: sticker.id },
    });
  }

  if (facts.turn) {
    doing.push({
      kind: "moment",
      id: "turn",
      at: now,
      mark: "on",
      title: facts.turn.label,
      sub: t`In Chat`,
      open: { to: "chat", thread: facts.turn.thread },
    });
  }
  for (const run of facts.running) {
    doing.push({
      kind: "moment",
      id: `run-${run.runId}`,
      at: now,
      mark: "on",
      // its own short label of what it's on, with the run's title under it; a run with no label is its title
      title: run.label ?? titleWords(run.title),
      sub: run.label ? titleWords(run.title) : run.chat,
      open: { to: "thing", id: run.runId },
    });
  }

  for (const routine of runningRoutines(facts)) {
    const at = routine.next;
    if (at === undefined || at <= now || at >= end) continue;
    later.push({
      kind: "moment",
      id: `routine-${routine.id}`,
      at,
      mark: "routine",
      title: washedTitle(routine.title ?? "") || t`A routine`,
      sub: routine.when,
      open: { to: "routine", id: routine.id },
    });
  }

  const byTime = (a: DayRow, b: DayRow) => a.at - b.at;
  return { earlier: earlier.sort(byTime), now: doing, later: later.sort(byTime), allDay: [] };
}

/** The routines that will run when their time comes: running, not being stopped, and not held. */
function runningRoutines(facts: LiveFacts): LiveFacts["routines"] {
  if (facts.routinesHeld) return [];
  return facts.routines.filter((r) => r.state === "active" && !r.isRemoving);
}

/**
 * The next six days, from tomorrow: each routine's next time, by day (a routine's later times aren't known here, only its next). Your
 * calendar isn't connected, so nothing else is on them.
 */
export function liveComingUp(facts: LiveFacts, days = 6): { day: number; items: AgendaItem[] }[] {
  // each day from its own midnight, so a day of 23 or 25 hours (the clocks changing) moves no routine into the next and heads it rightly
  const midnight = (d: number) => dayAt(facts.now, 1 + d, 0);
  const out: { day: number; items: AgendaItem[] }[] = [];
  const routines = runningRoutines(facts).filter((r) => r.next !== undefined && r.next >= midnight(0) && r.next < midnight(days));
  for (let d = 0; d < days; d++) {
    const day = midnight(d);
    const next = midnight(d + 1);
    const items: AgendaItem[] = routines
      .filter((r) => (r.next as number) >= day && (r.next as number) < next)
      .sort((a, b) => (a.next as number) - (b.next as number))
      .map((r) => ({
        id: `routine-${r.id}`,
        kind: "routine",
        title: washedTitle(r.title ?? "") || t`A routine`,
        at: r.next as number,
        from: "sylo",
        note: r.when,
        routineId: r.id,
      }));
    if (items.length) out.push({ day, items });
  }
  return out;
}

/**
 * Needs you, in order: the cards that ask for an answer (an approval, a confirm, a routine to sign), then the runs waiting on you that no
 * card already stands for. A run that waits on its own approval card is that card: it shows once.
 */
export function needsOf<A extends { readonly runId?: string }, R extends { readonly id: string }>(asks: readonly A[], waiting: readonly R[]): (A | R)[] {
  const asked = new Set(asks.flatMap((a) => (a.runId === undefined ? [] : [a.runId])));
  return [...asks, ...waiting.filter((r) => !asked.has(r.id))];
}
