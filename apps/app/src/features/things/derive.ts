/**
 * Derived, presentational facts about a Thing at a given moment: its latest line's time, the next
 * look, the meta line under a row and the record (timeline) on the detail page. Pure: the same
 * thing and clock always read the same, on every platform.
 */

import { plural, t } from "@lingui/core/macro";
import { reminderWord, wallIn } from "./reminders";
import { thingTitle } from "./run-title";
import { inSentence, looks, nextShort, short, stamp } from "./time";
import { isClosed, type Section, sectionOf, type Thing, type ThingStep } from "./types";

export type Entry =
  | { kind: "step"; id: string; label: string; at: number; state: ThingStep["state"] | "running"; site?: string; actions?: string[]; detail?: string }
  | { kind: "earlier"; id: string; text: string; at: number };

export type Derived = {
  section: Section;
  /** When Sylo's latest line was written; null when the thing carries no time for it (a run's label has none). */
  lineAt: number | null;
  /** The next look (watches) or the next date (chores), if there is one. */
  nextAt: number | null;
  /** The small line under a row ("Next check 6 PM · every 6 hours", "Now: reading reviews of Casa Lume"). */
  meta: string;
  /** VoiceOver form of the meta line. */
  metaSpoken: string;
  /** The sites Sylo used, newest first (letter discs). */
  sites: string[];
  /** Steps on record (looks included). */
  stepCount: number;
  /** Watching: 0..1 of the way from the last look to the next (the dial's hand). */
  dial: number;
};

/** How many recent looks the record lists before summing up the rest. */
const LISTED_LOOKS = 3;

export function derive(thing: Thing, now: number): Derived {
  const section = sectionOf(thing.state);
  const steps = thing.steps ?? [];
  let lineAt = thing.lineAt ?? 0;
  let nextAt: number | null = thing.nextAt ?? null;
  let meta = "";
  let metaSpoken = "";
  let dial = 0;
  const live = thing.state === "watching" && thing.cadence;
  if (!lineAt && thing.cadence) lineAt = looks(thing.cadence, thing.closedAt ?? now).last;
  if (thing.reminder) {
    // its row's line is when it fires (./reminders.ts), so it has no small print; its dial's hand points at the hour it fires
    const wall = wallIn(thing.reminder.at, thing.reminder.zone);
    dial = ((wall.hour % 12) + wall.minute / 60) / 12;
  } else if (isClosed(thing.state)) {
    // what is over says how, and when, in its small print
    meta = stateWords(thing, now);
    metaSpoken = `${meta.replace(" · ", ", ")}.`;
  } else if (live && thing.cadence) {
    const l = looks(thing.cadence, now);
    if (!lineAt) lineAt = l.last;
    nextAt = l.next;
    dial = (now - l.last) / (l.next - l.last);
    // the row's time already says when it last looked; the meta line says when it looks next, and how often
    const words = thing.cadence.words;
    const nextWhen = nextShort(l.next, now);
    const lastAt = spokenWhen(l.last, now);
    const nextIn = inSentence(l.next, now);
    meta = t`Next check ${nextWhen} · ${words}`;
    metaSpoken = t`Last checked ${lastAt}. Next check ${nextIn}, then ${words}.`;
  } else if (thing.state === "watching" && thing.nextAt) {
    // a chore: its rhythm, then the next date ("Every 3 months · next Nov 7")
    const last = Math.max(lineAt, ...steps.map((x) => x.at));
    // with nothing before it to measure from (a routine's first time), the hand rests at the start
    dial = last > 0 ? (now - last) / (thing.nextAt - last) : 0;
    const nextWhen = nextShort(thing.nextAt, now);
    const nextIn = inSentence(thing.nextAt, now);
    const repeat = thing.repeat;
    meta = repeat ? t`Next ${nextWhen} · ${repeat}` : t`Next ${nextWhen}`;
    metaSpoken = repeat ? t`${upperFirst(repeat)}. Next ${nextIn}.` : t`Next ${nextIn}.`;
  } else if (thing.state === "watching" && thing.repeat) {
    // a routine with no next time (paused): its rhythm alone
    meta = upperFirst(thing.repeat);
    metaSpoken = `${meta}.`;
  } else if (thing.chat || thing.steps === undefined) {
    // a run's record is what this device heard of it, not a count of steps: what the row can say is the chat it belongs to
    const chatName = thing.chat?.name ?? "";
    meta = thing.chat && !isClosed(thing.state) ? t`In ${chatName}` : "";
    metaSpoken = meta ? `${meta}.` : "";
  } else if (thing.state === "on") {
    const n = steps.length;
    // what's happening right now leads; the count is the receipt so far
    const doing = lowerFirst(thing.doing?.label ?? "");
    const sofar = plural(n, { one: "# step so far", other: "# steps so far" });
    meta = thing.doing ? t`Now: ${doing}` : sofar;
    metaSpoken = thing.doing ? t`Now ${doing}. ${sofar}.` : meta;
  } else if (thing.state === "needs") {
    const sites = uniqueSites(thing);
    const stepsWords = plural(steps.length, { one: "# step", other: "# steps" });
    const sitesWords = plural(sites.length, { one: "# site", other: "# sites" });
    meta = sites.length ? t`${stepsWords} · ${sitesWords}` : stepsWords;
    metaSpoken = meta.replace(" · ", ", ");
  }
  const stepCount = steps.length + (thing.cadence ? thing.cadence.looks : 0);
  return { section, lineAt: lineAt || null, nextAt, meta, metaSpoken, sites: uniqueSites(thing), stepCount, dial };
}

/** The record, newest first: Sylo's steps and looks, what's running now, and how it began. */
export function record(thing: Thing, now: number): Entry[] {
  const out: Entry[] = [];
  if (thing.state === "on" && thing.doing) out.push({ kind: "step", id: "doing", label: thing.doing.label, at: now, state: "running", site: thing.doing.site });
  for (const s of thing.steps ?? [])
    out.push({ kind: "step", id: s.id, label: s.label, at: s.at, state: s.state, site: s.site, actions: s.actions, detail: s.detail });
  if (thing.cadence && (thing.state === "watching" || thing.before === "watching")) {
    const c = thing.cadence;
    // a stopped watch keeps the looks it took, up to when you stopped it
    const l = looks(c, thing.closedAt ?? now);
    const listed = l.recent.slice(0, LISTED_LOOKS);
    listed.forEach((at, i) => {
      out.push({ kind: "step", id: `look-${i}`, label: c.lookLabel, at, state: "done", site: c.lookSite, actions: [c.found[Math.min(i, c.found.length - 1)]] });
    });
    const rest = c.looks - listed.length;
    if (rest > 0) {
      const oldest = c.found[c.found.length - 1];
      const same = c.found.length === 1;
      out.push({
        kind: "earlier",
        id: "earlier",
        // why the oldest look's time: the summary sits where those looks happened, under the listed ones
        at: listed[listed.length - 1] - 1,
        text: same ? earlierEach(rest, lowerFirst(oldest)) : plural(rest, { one: "# earlier check", other: "# earlier checks" }),
      });
    }
  }
  // the record always begins where the task did: "Added <title>", with what you asked as its words (a run lists its own start)
  if (!out.some((e) => e.id.endsWith("-start"))) {
    const first = Math.min(...out.map((e) => e.at));
    out.push({
      kind: "step",
      id: "added",
      label: addedWords(thingTitle(thing)),
      at: thing.origin?.at ?? (Number.isFinite(first) ? first - 1 : now),
      state: "done",
      ...(thing.origin ? { detail: thing.origin.text } : null),
    });
  }
  // newest first; a running step always leads, and the task's beginning always closes the record
  return out.sort((a, b) => rank(a) - rank(b) || b.at - a.at);
}

function rank(e: Entry) {
  if (e.kind === "step" && e.state === "running") return 0;
  if (e.id === "added") return 2;
  return 1;
}

/**
 * What a thing's page draws beside its state, title and acts: each part only when the thing has it. A run has a title, a state, a label, a
 * chat and what this device heard of it, so its page has no facts, readings or what comes next: there is nothing true to put in them.
 */
export type PageParts = {
  /** Sylo's line, and under it whose it is and when (only a line with a time has the second). */
  line: boolean;
  byline: boolean;
  /** "The brief": what it was asked to do. */
  brief: boolean;
  /** The chat it belongs to. */
  chat: boolean;
  /** "On each check": the readings against your line. */
  series: boolean;
  /** "Next": what happens next, in Sylo's words. */
  next: boolean;
  /** "Where it stands": the label and value rows. */
  facts: boolean;
  /** "What Sylo did": the steps on record. */
  record: boolean;
};

export function pageParts(thing: Thing, now: number): PageParts {
  return {
    line: !!thing.line,
    byline: !!thing.line && thing.lineAt !== undefined,
    brief: !!thing.brief,
    chat: thing.chat !== undefined,
    series: thing.series !== undefined,
    next: !isClosed(thing.state) && nextWords(thing, now) !== null,
    facts: (thing.facts?.length ?? 0) > 0,
    record: thing.steps !== undefined,
  };
}

/**
 * What a task waiting on the person says: "Needs you" when it waits on their hand in a browser, "Needs your answer" when it put a question,
 * "Needs your OK" for an approval. The hand-over wins: a question asked while the person holds the browser is still their hand it needs.
 */
export function needsWords(thing: Pick<Thing, "hand" | "asks">): string {
  return thing.hand === true ? t`Needs you` : thing.asks === true ? t`Needs your answer` : t`Needs your OK`;
}

/** The record's first line, "Added “Lisbon”": one message wherever a task's beginning is written. */
export function addedWords(title: string): string {
  return t`Added “${title}”`;
}

function earlierEach(rest: number, found: string): string {
  return plural(rest, { one: `# earlier check, “${found}”`, other: `# earlier checks, each “${found}”` });
}

/** A state in words, with its cadence or its time: "Watching · every 6 hours", "Stopped · 9:41 AM". `on`: the build's words for the group Sylo is in the middle of. */
export function stateWords(thing: Thing, now: number, on = t`On it`): string {
  const at = thing.closedAt ? short(thing.closedAt, now) : null;
  if (thing.reminder) return reminderWord();
  // a to-do is ticked or not; it is never "watching"
  if (thing.todo) return thing.state === "done" ? doneWords(at) : t`To do`;
  switch (thing.state) {
    case "needs":
      return needsWords(thing);
    case "on":
      return thing.queued === true ? t`Waiting` : on;
    case "watching": {
      const words = thing.cadence?.words ?? "";
      const repeat = thing.repeat ?? "";
      return thing.cadence ? t`Watching · ${words}` : thing.repeat ? t`Scheduled · ${repeat}` : t`Watching`;
    }
    case "done":
      return doneWords(at);
    case "stopped":
      return at === null ? t`Stopped` : t`Stopped · ${at}`;
    case "failed":
      return at === null ? t`Didn’t finish` : t`Didn’t finish · ${at}`;
    case "ended":
      return at === null ? t`Ended` : t`Ended · ${at}`;
  }
}

const doneWords = (at: string | null): string => (at === null ? t`Done` : t`Done · ${at}`);

/** What happens next, in Sylo's words, with the real next time for a watch. */
export function nextWords(thing: Thing, now: number): string | null {
  if (thing.state === "watching" && thing.cadence) {
    const l = looks(thing.cadence, now);
    const when = inSentence(l.next, now);
    const words = thing.cadence.words;
    const until = thing.cadence.until;
    return until ? t`I’ll check again ${when}, then ${words} ${until}.` : t`I’ll check again ${when}, then ${words}.`;
  }
  return thing.next ?? null;
}

/**
 * A thing as a screen reader says it on the list: its title, its state, Sylo's line and the small print, each a sentence of its own. A line
 * that doesn't end its own sentence (a run's short label: "Reading reviews") gets its full stop, so the next part never runs into it.
 */
export function spokenThing(thing: Thing, state: string, metaSpoken: string): string {
  const closes = (words: string) => (/[.!?…]$/.test(words) ? words : `${words}.`);
  return [closes(thingTitle(thing)), closes(state), thing.line ? closes(thing.line.trim()) : "", metaSpoken].filter(Boolean).join(" ");
}

/** "at 12:04 PM" today, else the day word ("yesterday", "Mon"). */
function spokenWhen(ms: number, now: number) {
  const s = short(ms, now);
  return s === stamp(ms) ? t`at ${s}` : s === t`Yesterday` ? t`yesterday` : t`on ${s}`;
}

function uniqueSites(thing: Thing): string[] {
  const all = [thing.doing?.site, ...(thing.steps ?? []).map((s) => s.site), thing.cadence?.lookSite].filter((d): d is string => !!d);
  return all.filter((d, i) => all.indexOf(d) === i);
}

function upperFirst(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function lowerFirst(s: string) {
  return s.charAt(0).toLowerCase() + s.slice(1);
}
