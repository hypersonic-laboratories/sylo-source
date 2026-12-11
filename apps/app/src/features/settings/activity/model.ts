/**
 * The person's own Activity log, as the screen reads it (client protocol, rules 682 to 686): what was done to their things, newest first, as
 * metadata only. This file is the pure part: an event becomes a plain first-person sentence, the sentences gather by day, pages merge without
 * doubles, and a refusal becomes the state the screen draws. No module here knows the app, so each is testable alone.
 *
 * An event holds no content (a login's site, a kind, an item id, a device id): the wording below names a kind and a site, never an item's own
 * words, and never shows an item id. The detail names the device in plain words: "This device", the name the person's device list gives it,
 * or "Another device" when that list does not know it. Never its id.
 */

import { t } from "@lingui/core/macro";
import type { ActivityEntry, AuditEvent } from "@sylo/protocol/client/audit";
import { i18n } from "@/i18n";
import { unnamedSylo } from "@/i18n/words";
import { dayLabel, moment, stamp, weekday } from "../../things/time";

export type { ActivityEntry, AuditEvent };

type Kind = NonNullable<AuditEvent["kind"]>;
type Outcome = NonNullable<AuditEvent["outcome"]>;

/** An autonomy level's name (the glossary's: the same words as Settings' own `levelWord`, which this pure file leaves to the screens). */
function levelWord(level: NonNullable<AuditEvent["level"]>): string {
  switch (level) {
    case "conservative":
      return t`Conservative`;
    case "proactive":
      return t`Proactive`;
    case "transcendence":
      return t`Transcendence`;
  }
}

const sentenceCase = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/** What a kind is called in a sentence, with its article. A kind the event leaves out, or `other`, is "an item". */
function noun(kind: Kind | undefined): string {
  switch (kind ?? "other") {
    case "login":
      return t`a login`;
    case "card":
      return t`a card`;
    case "site":
      return t`a site`;
    case "note":
      return t`a note`;
    case "page":
      return t`a page`;
    case "todo":
      return t`a task`;
    case "routine":
      return t`a routine`;
    case "document":
      return t`a document`;
    case "idea":
      return t`an idea`;
    case "profile":
      return t`a profile`;
    default:
      return t`an item`;
  }
}

/** The same, as a heading in the detail. */
function kindName(kind: Kind): string {
  switch (kind) {
    case "login":
      return t`Login`;
    case "card":
      return t`Card`;
    case "site":
      return t`Site`;
    case "note":
      return t`Note`;
    case "page":
      return t`Page`;
    case "todo":
      return t`Task`;
    case "routine":
      return t`Routine`;
    case "document":
      return t`Document`;
    case "idea":
      return t`Idea`;
    case "profile":
      return t`Profile`;
    case "other":
      return t`Item`;
  }
}

/** What was done, as `[done, tried]`: "added a login for x" and "add a login for x" (after "tried to"). */
function phrases(event: AuditEvent): [string, string] {
  const what = noun(event.kind);
  const { site } = event;
  switch (event.action) {
    case "vault.add":
      return site === undefined ? [t`added ${what}`, t`add ${what}`] : [t`added ${what} for ${site}`, t`add ${what} for ${site}`];
    case "vault.edit":
      return site === undefined ? [t`changed ${what}`, t`change ${what}`] : [t`changed ${what} for ${site}`, t`change ${what} for ${site}`];
    case "vault.delete":
      return site === undefined ? [t`removed ${what}`, t`remove ${what}`] : [t`removed ${what} for ${site}`, t`remove ${what} for ${site}`];
    case "vault.use":
      if (event.kind === "card") return site === undefined ? [t`used ${what}`, t`use ${what}`] : [t`used ${what} at ${site}`, t`use ${what} at ${site}`];
      return site === undefined ? [t`signed in with a saved login`, t`sign in with a saved login`] : [t`signed in to ${site}`, t`sign in to ${site}`];
    case "autonomy.set": {
      if (event.level === undefined) return [t`changed autonomy`, t`change autonomy`];
      const level = levelWord(event.level);
      return [t`set autonomy to ${level}`, t`set autonomy to ${level}`];
    }
    case "sylo.edit":
      return site === undefined ? [t`changed ${what}`, t`change ${what}`] : [t`changed ${what} on ${site}`, t`change ${what} on ${site}`];
  }
}

/** "You" or the being's name (`name`: what the person calls their Sylo, as a sentence starts with it). */
export const whoIs = (event: Pick<AuditEvent, "actor">, name: string = sentenceCase(unnamedSylo())): string => (event.actor === "person" ? t`You` : name);

/** What happened as one plain sentence: "You added a login for example.com", "Your Sylo tried to sign in to example.com, and it was declined". */
export function sentence(event: AuditEvent, name?: string): string {
  const [done, tried] = phrases(event);
  const who = whoIs(event, name);
  const outcome: Outcome = event.outcome ?? "done";
  if (outcome === "done") return t`${who} ${done}`;
  return outcome === "refused" ? t`${who} tried to ${tried}, and it was declined` : t`${who} tried to ${tried}, but it didn’t work`;
}

/** One row of the list. */
export type ActivityRow = {
  readonly seq: number;
  readonly text: string;
  /** The time of day, "9:41 AM". */
  readonly time: string;
  readonly at: number;
};

export type ActivityDay = { readonly key: string; readonly title: string; readonly rows: readonly ActivityRow[] };

const dayKey = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/** Entries newest first, gathered by calendar day: "Today", "Yesterday", then the date. */
export function activityDays(entries: readonly ActivityEntry[], now: number, name?: string): ActivityDay[] {
  const days: { key: string; title: string; rows: ActivityRow[] }[] = [];
  for (const { seq, event } of entries) {
    const key = dayKey(event.at);
    let day = days.at(-1);
    if (day?.key !== key) {
      day = { key, title: dayLabel(event.at, now), rows: [] };
      days.push(day);
    }
    day.rows.push({ seq, text: sentence(event, name), time: stamp(event.at), at: event.at });
  }
  return days;
}

/**
 * A page joined to what is held: events are kept once by their number in the log, newest first. `more` says older events remain: a page of the
 * newest that does not reach back to what is held leaves the answer as it was for the older part.
 */
export function mergePage(
  held: { readonly entries: readonly ActivityEntry[]; readonly more: boolean },
  page: { readonly events: readonly ActivityEntry[]; readonly more: boolean },
): { entries: ActivityEntry[]; more: boolean } {
  const bySeq = new Map<number, ActivityEntry>();
  for (const entry of held.entries) bySeq.set(entry.seq, entry);
  for (const entry of page.events) bySeq.set(entry.seq, entry);
  const entries = [...bySeq.values()].sort((a, b) => b.seq - a.seq);
  const pageOldest = page.events.reduce<number | undefined>((least, each) => (least === undefined || each.seq < least ? each.seq : least), undefined);
  const heldOldest = held.entries.at(-1)?.seq;
  // a page that ends short of the log's start says there is more; one that stops above entries already held leaves that to what was held
  const more = !page.more ? false : pageOldest !== undefined && heldOldest !== undefined && heldOldest < pageOldest ? held.more : true;
  return { entries, more };
}

/** The `before` to ask for the next page: the number of the oldest event held. */
export const oldestSeq = (entries: readonly ActivityEntry[]): number | undefined => entries.at(-1)?.seq;

/** Why no list: the screen's state for a refusal. A code a later minor adds reads as unavailable. */
export type Problem = "sealed" | "busy" | "unavailable" | "offline" | "unsupported";

export function problemOf(answer: { outcome: "refused" | "offline" | "unsupported"; code?: string | undefined }): Problem {
  if (answer.outcome === "offline") return "offline";
  if (answer.outcome === "unsupported") return "unsupported";
  switch (answer.code) {
    case "no_keys":
      return "sealed";
    case "busy":
      return "busy";
    default:
      return "unavailable";
  }
}

/** What each problem says, and whether Try again can help. */
function problemWords(problem: Problem): { title: string; line: string; again: boolean } {
  switch (problem) {
    case "sealed":
      return { title: t`Your activity is locked`, line: t`It stays locked until you unlock your Sylo on your phone. Then try again.`, again: true };
    case "offline":
      return { title: t`You’re offline`, line: t`Your activity shows when you’re back online.`, again: true };
    case "busy":
      return { title: t`Your Sylo is busy`, line: t`Try again in a moment.`, again: true };
    case "unavailable":
      return { title: t`Your activity isn’t available right now`, line: t`Try again in a moment.`, again: true };
    case "unsupported":
      return { title: t`Your Sylo needs an update`, line: t`Update your Sylo to see what was done to your things.`, again: false };
  }
}

// getters: read when drawn, so a change of language shows
export const PROBLEM_WORDS: Record<Problem, { title: string; line: string; again: boolean }> = {
  get sealed() {
    return problemWords("sealed");
  },
  get offline() {
    return problemWords("offline");
  },
  get busy() {
    return problemWords("busy");
  },
  get unavailable() {
    return problemWords("unavailable");
  },
  get unsupported() {
    return problemWords("unsupported");
  },
};

export const ACTIVITY_WORDS = {
  get title() {
    return t`Activity`;
  },
  get row() {
    return t`Activity`;
  },
  get rowLine() {
    return t`What you and your Sylo did to your things`;
  },
  get rowHint() {
    return t`Shows a list of what was done`;
  },
  get note() {
    return t`A private record of what you and your Sylo did to your things, kept for a year.`;
  },
  get empty() {
    return t`Nothing yet. What you and your Sylo do to your logins, settings and things will show here.`;
  },
  get older() {
    return t`Load older`;
  },
  get olderFailed() {
    return t`Couldn’t load older activity.`;
  },
  get loading() {
    return t`Loading your activity`;
  },
  get none() {
    return t`This one isn’t here anymore`;
  },
  get noneLine() {
    return t`Your activity is kept for a year, and up to 5,000 events.`;
  },
  get safe() {
    return t`This record holds no passwords, card numbers or text. Only that it happened.`;
  },
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Tuesday, October 20, 2026 at 9:41 AM". */
export function fullDate(at: number): string {
  if (i18n.locale !== "en") return i18n.date(at, { dateStyle: "full", timeStyle: "short" });
  const d = new Date(at);
  return `${weekday(at)}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} at ${stamp(at)}`;
}

/** A device the person's list knows, as much as the detail needs of it. */
export type KnownDevice = { readonly id: string; readonly name: string; readonly isThis: boolean };

/** The device in plain words: "This device", its name from the person's device list, else "Another device". Never its id. */
export function deviceWords(id: string, known: readonly KnownDevice[]): string {
  const device = known.find((each) => each.id === id);
  if (device === undefined) return t`Another device`;
  if (device.isThis) return t`This device`;
  return device.name.trim() === "" ? t`Another device` : device.name;
}

export type DetailLine = { readonly label: string; readonly value: string };

/** What the detail sheet shows of an event. */
export type ActivityDetail = {
  readonly title: string;
  /** "Today, 9:41 AM" under the title. */
  readonly when: string;
  readonly lines: readonly DetailLine[];
  /** Whether it did not go through. A decline is not an error: it is read as plain text, never drawn as one. */
  readonly problem: boolean;
};

export function activityDetail(event: AuditEvent, now: number, devices: readonly KnownDevice[] = [], name?: string): ActivityDetail {
  const lines: DetailLine[] = [
    { label: t`Who`, value: whoIs(event, name) },
    { label: t`When`, value: fullDate(event.at) },
  ];
  const outcome = event.outcome ?? "done";
  lines.push({ label: t`Result`, value: outcome === "done" ? t`Done` : outcome === "refused" ? t`Declined` : t`Didn’t work` });
  if (event.kind !== undefined) lines.push({ label: t`Kind`, value: kindName(event.kind) });
  if (event.site !== undefined) lines.push({ label: t`Site`, value: event.site });
  if (event.level !== undefined) lines.push({ label: t`Autonomy`, value: levelWord(event.level) });
  if (event.device !== undefined) lines.push({ label: t`Device`, value: deviceWords(event.device, devices) });
  return { title: sentence(event, name), when: moment(event.at, now), lines, problem: outcome !== "done" };
}
