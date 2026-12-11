/**
 * Pages worked out from notes, on the device: a page is the notes that name a subject, and nothing more is claimed about it.
 *
 *   const { pages, you } = derivePages(notes, Date.now());
 *   pages[0]          // the closest: { id, name, kind, ring: 1, notes (newest first), links, second, newest, … }
 *   you               // the notes that name no subject: You's
 *
 * A note says who or what it is about with up to three subjects, each a name and one of the ten kinds (`about`). Nothing is kept for a
 * page: the same notes and the same clock always make the same pages, in whatever order the notes arrive.
 *
 * - One page per subject, by its name as names are compared (the keeping setting's rule: NFKC, letters without case, each run of
 *   white space one space). "Ana" and "ana" are one page. Its spelling and kind are the ones its notes carry; where they differ, the
 *   newest note's.
 * - A page's notes are newest first, by when each was last written (`changed ?? at`).
 * - How close a page sits is the rank of its score: each note counts for 1 when it is written and half as much every sixty days
 *   after. The first five are the inner ring, the next ten the second, the rest the far side. Every score falls at the same rate, so
 *   time alone never reorders pages: only a note written, changed or forgotten does.
 * - A fact that states something of the person ("Your company is Lumen") is You's as well as its subject's: the one note, on both pages.
 * - The globe draws the first sixty; the rest are in the index only (`indexOnly`).
 * - Two pages are connected when one note names both. A connection has no name, and each pair is listed once on each page. Your own page's
 *   connections are not made here: they come from the facts that are yours and from the pages' boxes (./links).
 * - A page's id is made from the compared name and says nothing a person can read: it goes in a route, and a route can end up in a
 *   browser's history or a report (an issue report carries the route it was sent from), where a name must not. Unkeyed (`pageId`) it
 *   is only unreadable, not secret: anyone can hash a list of common names and match one. A build with a backend keys it with a key
 *   that stays on the device (`keyedPageIds`), so a route in a report names no one to anyone without that key.
 *
 * Pure: no store, no screen, no clock of its own.
 */

import { t } from "@lingui/core/macro";
import { asSecondPerson, type NameExpressions, personNames } from "@sylo/mepedia/person-voice";
import { isOfPerson } from "@sylo/mepedia/voice";
import { MAX_NOTE_SUBJECTS, type NoteSubjectKind } from "@sylo/protocol/client/frames";
import { subjectKey } from "@sylo/protocol/client/keeping";
import type { Relation } from "../relationship";
import type { Kind } from "../types";
import { kindWordOf, noteCount } from "../words";
import { hex, hmacSha256, utf8 } from "./hmac";

/** A subject a note names: who or what it is about, and which of the ten kinds of thing that is (the protocol's one list). */
export type About = { name: string; kind: NoteSubjectKind };

/** The protocol's kinds of subject are the ten kinds of page, no more and no fewer: this stops compiling the day they part. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export const KINDS_AGREE: Same<NoteSubjectKind, Kind> = true;

/** A note, as much of it as a page is made from. A local type: the wire carries `about` later. */
export type AboutNote = {
  id: string;
  text: string;
  /** When it was noted, and when its words were last changed if they were (ms). */
  at: number;
  changed?: number;
  /** Up to three subjects, the first the main one. */
  about?: readonly About[];
  /** Hidden until shown (rule 371): it never stands in a page's preview. */
  sensitive?: true;
  /** What the note is worth (0 to 100) and who wrote it, where the note carries them: whether its subject is a page (./worthy). */
  importance?: number;
  by?: "sylo" | "you" | "import";
  /** What the note is, where the writer states it (`NotedLine.claim`): a preference is a taste, never read out of the note's words. */
  claim?: "preference" | "plan" | "event" | "person" | "project" | "state";
  /** What the page the note is about is to you, where the writer states it as a field (`../relationship`); a note without one states no tie. */
  relation?: Relation;
};

/** What a page says of itself in a card or a row: its newest note's words, and never a sensitive note's. */
export function previewOf(notes: readonly AboutNote[]): string {
  const shown = notes.find((note) => note.sensitive !== true);
  return shown === undefined ? (notes.length === 0 ? "" : t`Sensitive facts`) : shown.text;
}

/** A note counts for half as much every sixty days. */
export const HALF_LIFE = 60 * 86_400_000;
/** How many pages the inner ring and the second ring hold; the rest sit round the far side. */
export const INNER = 5;
export const SECOND = 10;
/** How many pages the globe draws. The ones after are in the index only. */
export const DRAWN = 60;
/** The most subjects one note names (the protocol's limit): the ones after are not read. */
export const SUBJECTS = MAX_NOTE_SUBJECTS;

export type DerivedPage = {
  /** Its name in a route: made from the compared name, the same for the same subject on every read. Never shown. */
  id: string;
  /** Its name as names are compared: who it is, whatever the spelling. Never shown, and never in a route. */
  key: string;
  /** The name as its notes spell it, and its kind. */
  name: string;
  kind: Kind;
  /** 1 is the inner ring, 3 the far side. */
  ring: 1 | 2 | 3;
  /** Past the globe's cap: in the index, and not drawn on the globe. */
  indexOnly: boolean;
  /** The sum of its notes' freshness. Never shown: only its rank is. */
  score: number;
  /** The notes that name it, newest first. */
  notes: readonly AboutNote[];
  /** The pages it is connected to (their ids), closest first: a note names both. */
  links: readonly string[];
  /** When it was last noted: its newest note's `changed ?? at`. */
  at: number;
  /** Under its name on a card or a row: its kind's word and how many notes ("Person · 3 notes"). */
  second: string;
  /** Its newest note's words. */
  newest: string;
};

export type Derived = {
  /** Every page, closest first. */
  pages: readonly DerivedPage[];
  /** The notes that name no subject, and those that state something of the person, newest first: they are You's. */
  you: readonly AboutNote[];
};

/** When a note was last written. */
export function writtenAt(note: Pick<AboutNote, "at" | "changed">): number {
  return note.changed ?? note.at;
}

/** What a note counts for at `now`: 1 as it is written, half every sixty days. A note dated after `now` (another clock) counts for 1. */
export function freshness(note: Pick<AboutNote, "at" | "changed">, now: number): number {
  return 0.5 ** (Math.max(0, now - writtenAt(note)) / HALF_LIFE);
}

/**
 * A page's id for a compared name: 16 hex digits from two 32-bit sums over its characters, behind a letter and a hyphen, so it is never
 * the word of another route under the tab ("you", "import", "history"). Safe in a URL as it stands.
 */
export function pageId(key: string): string {
  const sum = (seed: number): string => {
    let h = seed;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    // a last stir, so names that differ in one late character differ all through
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
    return (h >>> 0).toString(16).padStart(8, "0");
  };
  return `s-${sum(0x811c9dc5)}${sum(0x9747b28c)}`;
}

/**
 * Ids keyed with `secret`: the same for the same subject on every read with the same key, and nothing anyone can match a name against
 * without it. The key is the device's own, never sent: it keeps a page's route stable on the device and unmatchable off it.
 *
 * An HMAC-SHA-256 of the compared name under the key, its first 8 bytes in hex (./hmac). Not `pageId` with the key put first: each step
 * of that sum can be run backwards, so an id and a guessed name give back its state just after the key, and any two routes of one device
 * whose guesses give back the same state are both named, key or no key (derive.test.ts shows it). Each name's id is worked out once.
 */
export function keyedPageIds(secret: string): (key: string) => string {
  const secretBytes = utf8(secret);
  const made = new Map<string, string>();
  return (key) => {
    let id = made.get(key);
    if (id === undefined) {
      id = `s-${hex(hmacSha256(secretBytes, utf8(key)).subarray(0, 8))}`;
      made.set(key, id);
    }
    return id;
  };
}

const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Newest first; two notes of one moment keep the order of their ids, so two reads agree. */
const newestFirst = (a: AboutNote, b: AboutNote): number => writtenAt(b) - writtenAt(a) || byCodeUnits(a.id, b.id);

/** The subjects a note names, each once, in its order: at most three, and none with a name that compares as empty. */
function subjectsOf(note: AboutNote): { key: string; name: string; kind: Kind }[] {
  const out: { key: string; name: string; kind: Kind }[] = [];
  for (const each of note.about ?? []) {
    if (out.length === SUBJECTS) break;
    const key = subjectKey(each.name);
    if (key === "" || out.some((found) => found.key === key)) continue;
    out.push({ key, name: each.name, kind: each.kind });
  }
  return out;
}

/**
 * The pages `notes` make at `now`. `idOf` is `pageId`, and is here to be stood in for by a test: two names that made one id would be
 * told apart by a number after it, in the names' own order.
 */
export function derivePages(
  notes: readonly AboutNote[],
  now: number,
  idOf: (key: string) => string = pageId,
  /** Whether a subject is a page: the notes of one that is not stay with You (./worthy). Every subject is, by default. */
  keep: (subject: { key: string; name: string; kind: Kind; notes: readonly AboutNote[] }) => boolean = () => true,
  /** The name the person gave, which a fact kept of them says them by ("Mira's company is Lumen"). */
  person?: string,
): Derived {
  const names = personNames([person]);
  const patterns: NameExpressions = new Map();
  // one order for everything that follows, whatever order the notes came in
  const ordered = [...notes].sort(newestFirst);
  const you: AboutNote[] = [];
  const onYou = new Set<AboutNote>();
  const subjects = new Map<string, { key: string; name: string; kind: Kind; notes: AboutNote[]; score: number; near: Set<string> }>();
  for (const note of ordered) {
    const named = subjectsOf(note);
    if (
      named.length === 0 ||
      isOfPerson(
        asSecondPerson(note.text, names, note.about ?? [], patterns),
        note.about ?? [],
        note.importance === undefined ? undefined : note.importance / 100,
      )
    ) {
      you.push(note);
      onYou.add(note);
    }
    if (named.length === 0) {
      continue;
    }
    for (const { key, name, kind } of named) {
      let subject = subjects.get(key);
      if (subject === undefined) {
        // the notes come newest first, so the first to name a subject is its newest: its spelling and kind stand
        subject = { key, name, kind, notes: [], score: 0, near: new Set() };
        subjects.set(key, subject);
      }
      subject.notes.push(note);
      subject.score += freshness(note, now);
      // two people named in one note are connected only where the note states a relation, not where it merely names them both
      for (const other of named)
        if (other.key !== key && (kind !== "person" || other.kind !== "person" || note.relation !== undefined)) subject.near.add(other.key);
    }
  }

  // a subject the notes do not make a page of is a fact on You's page, with no row or disc of its own
  const dropped = new Set([...subjects.values()].filter((subject) => !keep(subject)).map((subject) => subject.key));
  if (dropped.size > 0) {
    for (const key of dropped) subjects.delete(key);
    for (const subject of subjects.values()) for (const key of dropped) subject.near.delete(key);
    for (const note of ordered) {
      const named = subjectsOf(note);
      if (named.length > 0 && named.every((each) => dropped.has(each.key)) && !onYou.has(note)) you.push(note);
    }
    you.sort(newestFirst);
  }

  // closest first: by score, and two of one score by name
  const ranked = [...subjects.values()].sort((a, b) => b.score - a.score || byCodeUnits(a.key, b.key));
  const rank = new Map(ranked.map((subject, at) => [subject.key, at]));
  const ids = new Map<string, string>();
  const taken = new Map<string, number>();
  for (const key of [...subjects.keys()].sort(byCodeUnits)) {
    const id = idOf(key);
    const times = (taken.get(id) ?? 0) + 1;
    taken.set(id, times);
    ids.set(key, times === 1 ? id : `${id}-${times}`);
  }

  const pages = ranked.map((subject, at): DerivedPage => {
    const newest = subject.notes[0] as AboutNote;
    return {
      id: ids.get(subject.key) as string,
      key: subject.key,
      name: subject.name,
      kind: subject.kind,
      ring: at < INNER ? 1 : at < INNER + SECOND ? 2 : 3,
      indexOnly: at >= DRAWN,
      score: subject.score,
      notes: subject.notes,
      links: [...subject.near].sort((a, b) => (rank.get(a) as number) - (rank.get(b) as number)).map((key) => ids.get(key) as string),
      at: writtenAt(newest),
      second: `${kindWordOf(subject)} · ${noteCount(subject.notes.length)}`,
      newest: previewOf(subject.notes),
    };
  });
  return { pages, you };
}
