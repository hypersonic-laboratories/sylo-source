/**
 * The hero: your day in your Sylo's words, one or two short sentences under the greeting, made of facts and never a mood. The first says
 * whether anything needs you; the second, the one most useful thing after that: what it is on right now, else what's next today, else
 * what it has done, else that the day is quiet. Full sentences per case, so each can become one message to translate.
 *
 *   heroLines({ needs: 1, answering: false, working: 2, next: null, done: 3 }, now)
 *   // { lead: "One thing needs you.", rest: "I’m working on two things." }
 *
 *   heroLines({ needs: 0, answering: false, working: 0, next: null, done: 0 }, nineAm)
 *   // { lead: "Nothing needs you.", rest: "A quiet morning so far." }
 *
 * Pure, and read whole by its tests. `factsOfDay` reads the facts off a built day (./day.ts), the sample's or a signed-in build's.
 */
import { plural, t } from "@lingui/core/macro";

import { clock } from "../things/time";
import type { Day, DayRow } from "./day";
import { ahead } from "./words";

export type HeroFacts = {
  /** How many things wait on the person (the Needs you cards). */
  readonly needs: number;
  /** The conversation's turn is running. */
  readonly answering: boolean;
  /** How many things your Sylo is on in the background. */
  readonly working: number;
  /** The next thing on the day, still today. */
  readonly next: { readonly title: string; readonly at: number } | null;
  /** How many things are done since midnight. */
  readonly done: number;
};

export type Hero = { readonly lead: string; readonly rest: string | null };

/** What waits on the person: "One thing needs you.", "Two things need you.", from ten on the digits. */
const needsLead = (n: number): string =>
  plural(n, {
    1: "One thing needs you.",
    2: "Two things need you.",
    3: "Three things need you.",
    4: "Four things need you.",
    5: "Five things need you.",
    6: "Six things need you.",
    7: "Seven things need you.",
    8: "Eight things need you.",
    9: "Nine things need you.",
    other: "# things need you.",
  });

const working = (n: number): string =>
  plural(n, {
    1: "I’m working on one thing.",
    2: "I’m working on two things.",
    3: "I’m working on three things.",
    4: "I’m working on four things.",
    5: "I’m working on five things.",
    6: "I’m working on six things.",
    7: "I’m working on seven things.",
    8: "I’m working on eight things.",
    9: "I’m working on nine things.",
    other: "I’m working on # things.",
  });

const answeringAndWorking = (n: number): string =>
  plural(n, {
    1: "I’m answering you, and working on one more thing.",
    2: "I’m answering you, and working on two more things.",
    3: "I’m answering you, and working on three more things.",
    4: "I’m answering you, and working on four more things.",
    5: "I’m answering you, and working on five more things.",
    6: "I’m answering you, and working on six more things.",
    7: "I’m answering you, and working on seven more things.",
    8: "I’m answering you, and working on eight more things.",
    9: "I’m answering you, and working on nine more things.",
    other: "I’m answering you, and working on # more things.",
  });

const doneToday = (n: number): string =>
  plural(n, {
    1: "I’ve done one thing today.",
    2: "I’ve done two things today.",
    3: "I’ve done three things today.",
    4: "I’ve done four things today.",
    5: "I’ve done five things today.",
    6: "I’ve done six things today.",
    7: "I’ve done seven things today.",
    8: "I’ve done eight things today.",
    9: "I’ve done nine things today.",
    other: "I’ve done # things today.",
  });

/** A time in a sentence: "noon" and "midnight" by name, else "6 PM", "3:30 PM". */
export function spokenClock(at: number): string {
  const d = new Date(at);
  if (d.getMinutes() === 0 && d.getHours() === 12) return t`noon`;
  if (d.getMinutes() === 0 && d.getHours() === 0) return t`midnight`;
  return clock(at);
}

/** The part of the day, for a quiet day's line: morning from 5 AM, afternoon from noon, evening from 6 PM (never "night": see words.ts). */
function partOfDay(now: number): "morning" | "afternoon" | "evening" {
  const h = new Date(now).getHours();
  return h >= 5 && h < 12 ? "morning" : h >= 12 && h < 18 ? "afternoon" : "evening";
}

export function heroLines(f: HeroFacts, now: number): Hero {
  const lead = f.needs > 0 ? needsLead(f.needs) : t`Nothing needs you.`;
  if (f.answering && f.working) return { lead, rest: answeringAndWorking(f.working) };
  if (f.answering) return { lead, rest: t`I’m answering you now.` };
  if (f.working) return { lead, rest: working(f.working) };
  if (f.next) {
    const title = f.next.title;
    const time = spokenClock(f.next.at);
    return { lead, rest: t`Next up: ${title} at ${time}.` };
  }
  if (f.done) return { lead, rest: doneToday(f.done) };
  if (f.needs) return { lead, rest: null };
  const part = partOfDay(now);
  return { lead, rest: part === "evening" ? t`A quiet evening.` : part === "morning" ? t`A quiet morning so far.` : t`A quiet afternoon so far.` };
}

/** What a row on the day is called in a sentence ("Next up: …"). */
function rowTitle(row: DayRow): string {
  switch (row.kind) {
    case "look":
      return ahead(row.label);
    case "agenda":
      return row.item.title;
    case "moment":
      return row.title;
    case "doing":
    case "work":
      return row.label;
  }
}

/** The facts the hero says, off a built day: `needs` is the Needs you cards' count, `answering` whether the conversation's turn runs. */
export function factsOfDay(day: Day, needs: number, answering = false): HeroFacts {
  // the turn is on the day's Now rows too: it's said as the turn, never also counted among the background things
  const working = day.now.filter((r) => !(r.kind === "moment" && r.id === "turn")).length;
  // a look you skipped won't happen, and a reminder you've done is done
  const next = day.later.find((r) => !(r.kind === "look" && r.skipped) && !(r.kind === "agenda" && r.done !== undefined)) ?? null;
  return {
    needs,
    answering,
    working,
    next: next ? { title: rowTitle(next), at: next.at } : null,
    done: day.earlier.length,
  };
}
