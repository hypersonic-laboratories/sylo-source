/**
 * What your Sylo learned about working with the person (client protocol, rules 815 to 818), as the screen reads it. Twice a day your Sylo looks back
 * over the person's own chat and keeps a few short lines: how to work with them (`way`) and what is particular to their apps and commands (`tool`).
 * Beside them come the standing instructions the person gave in chat (`told`), read only here: a word to their Sylo changes or drops one.
 * This file is the pure part: lines gather by kind, newest first, each with the day it was learned and a name for its Forget button; a refusal
 * becomes the state the screen draws; and the words are made with the Sylo's name in them. No module here knows the app, so each is testable alone.
 *
 * A line is the person's own content: it is shown and read aloud as plain text and never put in a log.
 */
import { plural, t } from "@lingui/core/macro";
import type { KnowHowLine, KnowTold } from "@sylo/protocol/client/know-how";

import { dayOnly, timeOfDay } from "@/i18n/format";
import { dayDiff, dayWords, stamp } from "../../things/time";

const dayOf = (at: number, now: number): string => dayOnly(at, () => dayWords(at, now));
const timeOf12 = (at: number): string => timeOfDay(at, () => stamp(at));

export type { KnowHowLine, KnowTold };

/** The two groups, in the order they are drawn. A kind a later minor adds is shown as `way`. */
export type Group = "way" | "tool";

/** A line, ready to draw. */
export type LearnedRow = {
  readonly id: number;
  readonly text: string;
  /** "Learned today", "Learned 3 days ago", "Learned Oct 5". */
  readonly learned: string;
  /** What assistive tech calls the Forget button: "Forget: <the line>", so several of them are told apart. */
  readonly forgetName: string;
  readonly at: number;
};

export type LearnedGroup = { readonly key: Group; readonly title: string; readonly rows: readonly LearnedRow[] };

const groupTitle = (group: Group): string => (group === "way" ? t`How to work with you` : t`Your apps and commands`);

/** The day a line was first written, in the words under it. A line dated in the future (a clock apart) reads as today. */
export function learnedLabel(at: number, now: number): string {
  const days = Math.max(0, dayDiff(at, now));
  if (days === 0) return t`Learned today`;
  if (days === 1) return t`Learned yesterday`;
  if (days < 7) return plural(days, { one: "Learned # day ago", other: "Learned # days ago" });
  const day = dayOf(at, now);
  return t`Learned ${day}`;
}

/** A standing instruction, ready to draw: its words and the day the person gave it. */
export type ToldRow = { readonly id: number; readonly text: string; readonly said: string };

/** The day an instruction was given, or last changed, in the words under it. One dated in the future reads as today. */
export function saidLabel(at: number, now: number): string {
  const days = Math.max(0, dayDiff(at, now));
  if (days === 0) return t`You said this today`;
  if (days === 1) return t`You said this yesterday`;
  if (days < 7) return plural(days, { one: "You said this # day ago", other: "You said this # days ago" });
  const day = dayOf(at, now);
  return t`You said this ${day}`;
}

/** The standing instructions in the order the server gave them, newest first. */
export function toldRows(told: readonly KnowTold[], now: number): ToldRow[] {
  return told.map(({ id, text, at }) => ({ id, text, said: saidLabel(timeOf(at) ?? now, now) }));
}

/** "Last looked back today at 9:41 AM", "yesterday at 9:41 AM", "Oct 15". */
export function reflectedLabel(at: number, now: number): string {
  const days = dayDiff(at, now);
  const time = timeOf12(at);
  if (days <= 0) return t`Last looked back today at ${time}`;
  if (days === 1) return t`Last looked back yesterday at ${time}`;
  const day = dayOf(at, now);
  return t`Last looked back ${day}`;
}

/** The time of an ISO string the server gave, or undefined for one that isn't a time. */
export function timeOf(iso: string | undefined): number | undefined {
  if (iso === undefined) return undefined;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? undefined : at;
}

const forgetName = (text: string): string => t`Forget: ${text}`;

/** The lines gathered by kind, newest first within each; an empty group is left out. */
export function learnedGroups(lines: readonly KnowHowLine[], now: number): LearnedGroup[] {
  const rows: Record<Group, LearnedRow[]> = { way: [], tool: [] };
  for (const line of lines) {
    const at = timeOf(line.at) ?? now;
    const group: Group = line.kind === "tool" ? "tool" : "way";
    rows[group].push({ id: line.id, text: line.text, learned: learnedLabel(at, now), forgetName: forgetName(line.text), at });
  }
  const groups: LearnedGroup[] = [];
  for (const key of ["way", "tool"] as const) {
    if (rows[key].length > 0) groups.push({ key, title: groupTitle(key), rows: rows[key].sort((a, b) => b.at - a.at || b.id - a.id) });
  }
  return groups;
}

/** Why no list: the screen's state for a refusal. A code a later minor adds reads as unavailable. */
export type Problem = "sealed" | "busy" | "unavailable" | "offline" | "unsupported";

/** What became of an ask that got no list: a refusal from `know_how` itself (`code`), or a `journal_result`'s outcome. */
export function problemOf(answer: { outcome?: "refused" | "offline" | "unsupported"; code?: string | undefined }): Problem {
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
export function problemWords(name: string): Record<Problem, { title: string; line: string; again: boolean }> {
  return {
    sealed: { title: t`What ${name} learned is locked`, line: t`Open the app on your phone to unlock ${name}, then try again.`, again: true },
    offline: { title: t`You’re offline`, line: t`What ${name} learned shows when you’re back online.`, again: true },
    busy: { title: t`${name} is busy`, line: t`Try again in a moment.`, again: true },
    unavailable: { title: t`What ${name} learned isn’t available right now`, line: t`Try again in a moment.`, again: true },
    unsupported: { title: t`${name} needs an update`, line: t`Update ${name} to see what it learned about working with you.`, again: false },
  };
}

/** Every word the screen says, made with the Sylo's name. */
export function learnedWords(name: string) {
  return {
    title: t`What ${name} learned`,
    row: t`What ${name} learned`,
    rowLine: t`The notes it keeps on how to work with you`,
    rowHint: t`The short notes ${name} keeps, which you can forget`,
    note: t`${name} looks back over your chats twice a day and keeps a few short notes on how to work with you. These notes shape how ${name} acts. It leaves out anything about your health, money or private life.`,
    empty: t`${name} hasn’t learned anything yet. It looks back about twice a day, once you’ve been chatting.`,
    loading: t`Loading what ${name} learned`,
    toldTitle: t`What you told ${name}`,
    toldNote: t`${name} goes by these. To change or drop one, say so in the chat.`,
    forget: t`Forget`,
    forgotten: t`Note forgotten.`,
    undo: t`Undo`,
    undoName: t`Undo forgetting that note`,
    forgetAll: t`Forget all`,
    forgetFailed: t`Couldn’t forget that. Try again.`,
    askTitle: (count: number) => plural(count, { one: "Forget # note?", other: "Forget all # notes?" }),
    askLine: t`${name} stops using them from the next thing it starts, and won’t write those same words again.`,
    askYes: t`Forget all`,
    askNo: t`Keep them`,
  };
}
