/**
 * Dev, in the sample-data build only: `/mepedia?world=live-dates`, a pretend session whose notes, pages and sources carry every date a
 * person or the model writes, in every style: day first ("5 Jan 2029", "3 February 2027"), ISO ("2026-04-09"), a long month ("June 14"),
 * a bare day and month ("14 June each year"), ordinals, and pages and events named by a date. Kept as they are said; the screens must
 * draw each of them month first, with the year only when it isn't the clock's (`?at=`).
 *
 * The date scan (tools/mepedia-date-scan) walks every Mepedia screen over this world at four clocks, two sizes and both themes, and fails on
 * any date that isn't drawn the one way. `DATE_FIXTURES` is what it checks the years against, handed over as `window.__syloDatesScan`.
 *
 * Nothing here runs outside the sample-data build, which no shipped app is (api/config.ts).
 */
import type { ListedSource, NoteSubject } from "@sylo/protocol/client/frames";

import type { PretendNotes, PretendPage } from "../pages/pretend-pages";
import type { SourcesSource, SourcesState } from "../sources/source";

import type { PretendNote } from "./pretend";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A day somebody wrote down. `y` absent: a day each year, said with no year. */
export type DateFixture = { y?: number; m: number; d: number };

export const F = {
  passport: { y: 2029, m: 1, d: 5 },
  gym: { y: 2026, m: 9, d: 22 },
  lapse: { y: 2027, m: 2, d: 3 },
  anniversary: { m: 6, d: 14 },
  dentist: { y: 2026, m: 11, d: 17 },
  photo: { y: 2026, m: 8, d: 3 },
  born: { y: 1990, m: 5, d: 12 },
  theo: { y: 2026, m: 4, d: 9 },
  biscuit: { y: 2019, m: 4, d: 23 },
  job: { y: 2026, m: 9, d: 14 },
  pip: { y: 2026, m: 9, d: 30 },
  dinner: { y: 2026, m: 10, d: 14 },
  flight: { y: 2027, m: 2, d: 7 },
  visit: { y: 2025, m: 7, d: 12 },
} as const satisfies Record<string, DateFixture>;

export const DATE_FIXTURES: readonly DateFixture[] = Object.values(F);

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ordinal = (d: number) => `${d}${d % 10 === 1 && d !== 11 ? "st" : d % 10 === 2 && d !== 12 ? "nd" : d % 10 === 3 && d !== 13 ? "rd" : "th"}`;
const pad = (n: number) => String(n).padStart(2, "0");

/** The styles people and models write a day in. */
export const say = {
  /** 5 Jan 2029 */
  dmy: (f: DateFixture) => `${f.d} ${SHORT[f.m - 1]} ${f.y}`,
  /** 5 January 2029 */
  dMy: (f: DateFixture) => `${f.d} ${LONG[f.m - 1]} ${f.y}`,
  /** 2029-01-05 */
  iso: (f: DateFixture) => `${f.y}-${pad(f.m)}-${pad(f.d)}`,
  /** January 5, 2029 */
  Mdy: (f: DateFixture) => `${LONG[f.m - 1]} ${f.d}, ${f.y}`,
  /** January 5th, 2029 */
  Mdoy: (f: DateFixture) => `${LONG[f.m - 1]} ${ordinal(f.d)}, ${f.y}`,
  /** 14 June */
  dm: (f: DateFixture) => `${f.d} ${LONG[f.m - 1]}`,
  /** June 14 */
  Md: (f: DateFixture) => `${LONG[f.m - 1]} ${f.d}`,
};

const THEO: NoteSubject = { name: "Theo", kind: "person" };
const LENA: NoteSubject = { name: "Lena", kind: "person" };
const PIP: NoteSubject = { name: "Pip", kind: "person" };
const BISCUIT: NoteSubject = { name: "Biscuit", kind: "pet" };
const NORTHWIND: NoteSubject = { name: "Northwind Labs", kind: "org" };
const LISBON: NoteSubject = { name: "Lisbon", kind: "place" };
/** Pages named by a date: the title is a date, drawn as one. */
const JUNE_14: NoteSubject = { name: say.dm(F.anniversary), kind: "event" };
const DINNER: NoteSubject = { name: say.dMy(F.dinner), kind: "event" };
const FLIGHT: NoteSubject = { name: say.dmy(F.flight), kind: "event" };

/** The ids of the sources the notes cite (22 characters, as a source's id is). */
export const SRC = {
  passport: "S0000000000000000000a1",
  gym: "S0000000000000000000a2",
  anniversary: "S0000000000000000000a3",
  theo: "S0000000000000000000a4",
  paste: "S0000000000000000000a5",
  entry: "S0000000000000000000a6",
} as const;

const QUOTE = {
  passport: `Remember that my passport expires ${say.dmy(F.passport)}`,
  gym: `I renewed my gym card on ${say.dmy(F.gym)}, it lapses on ${say.dMy(F.lapse)}`,
  anniversary: `my anniversary is ${say.dm(F.anniversary)}`,
  theo: `my nephew Theo was born ${say.dMy(F.theo)}`,
};

/** Notes, newest first: the person's, then each subject's. */
export function datesNotes(): PretendNote[] {
  return [
    { text: `My passport expires ${say.dmy(F.passport)}`, by: "you", ago: 2 * HOUR, sources: [{ source: SRC.passport, quote: QUOTE.passport }] },
    {
      text: `You renewed your gym card on ${say.dMy(F.gym)}, and it lapses on ${say.Mdy(F.lapse)}`,
      ago: 1 * DAY,
      sources: [{ source: SRC.gym, quote: QUOTE.gym }],
    },
    {
      text: `Your anniversary is ${say.dm(F.anniversary)} each year.`,
      ago: 2 * DAY,
      about: [JUNE_14],
      sources: [{ source: SRC.anniversary, quote: QUOTE.anniversary }],
    },
    {
      text: `Your anniversary is on ${say.Md(F.anniversary)}.`,
      ago: 3 * DAY,
      about: [JUNE_14],
      sources: [{ source: SRC.anniversary, quote: QUOTE.anniversary }],
    },
    { text: `Your dentist appointment is on ${say.dmy(F.dentist)}`, ago: 5 * DAY },
    { text: `Your passport photo was taken on ${say.iso(F.photo)}`, ago: 6 * DAY },
    { text: `Theo is your nephew, born on ${say.dMy(F.theo)}`, ago: 4 * DAY, about: [THEO], sources: [{ source: SRC.theo, quote: QUOTE.theo }] },
    {
      text: `Lena is your sister. She was born on ${say.dMy(F.born)} and lives in Lisbon.`,
      ago: 7 * DAY,
      about: [LENA, LISBON],
      sources: [{ source: SRC.paste }],
    },
    { text: `Lena’s birthday is ${say.iso(F.born)}`, ago: 8 * DAY, about: [LENA] },
    { text: `Biscuit was born ${say.dMy(F.biscuit)}`, ago: 9 * DAY, about: [BISCUIT], sources: [{ source: SRC.entry }] },
    { text: `You start a new job at Northwind Labs on ${say.dMy(F.job)}`, ago: 10 * DAY, about: [NORTHWIND] },
    { text: `Pip’s birthday is ${say.iso(F.pip)}`, ago: 11 * DAY, about: [PIP] },
    { text: `Board dinner on ${say.dMy(F.dinner)}`, ago: 12 * DAY, about: [DINNER] },
    { text: `Flight to Lisbon on ${say.dMy(F.flight)}`, ago: 13 * DAY, about: [FLIGHT] },
    { text: `You last visited Lisbon on ${say.Mdoy(F.visit)}`, ago: 45 * DAY, about: [LISBON] },
    { text: `You were born on ${say.dmy(F.born)}`, by: "you", ago: 120 * DAY },
  ];
}

const cite = (notes: PretendNotes, name: string | undefined, i: number): string => {
  const id = (name === undefined ? notes.unfiled() : notes.about(name))[i];
  return id === undefined ? "" : `[^n${id}]`;
};

/** The people's pages: rows (some dates), a lead and a section, each citing its notes. */
export function datesPages(): PretendPage[] {
  return [
    {
      subject: "you",
      by: "sylo",
      ago: 1 * DAY,
      article: (notes) => {
        // the person's own notes, newest first: passport, gym, dentist, photo, born
        const c = (i: number) => cite(notes, undefined, i);
        return [
          `[fact birthday]: <${say.iso(F.born)}${c(4)}>`,
          "",
          `You renewed your gym card on ${say.Mdy(F.gym)}, and it lapses on ${say.Mdy(F.lapse)}.${c(1)} Your passport expires ${say.dmy(F.passport)}.${c(0)}`,
          "",
          "## Dates",
          "",
          `Your dentist appointment is on ${say.dMy(F.dentist)}.${c(2)} Your passport photo was taken on ${say.iso(F.photo)}.${c(3)}`,
        ].join("\n");
      },
    },
    {
      subject: THEO,
      by: "sylo",
      ago: 4 * DAY,
      article: (notes) =>
        [
          `[fact subject_connection]: <Your nephew${cite(notes, "Theo", 0)}>`,
          `[fact birthday]: <${say.iso(F.theo)}${cite(notes, "Theo", 0)}>`,
          "",
          `Theo is your nephew, born on ${say.Mdy(F.theo)}.${cite(notes, "Theo", 0)}`,
        ].join("\n"),
    },
    {
      subject: LENA,
      by: "sylo",
      ago: 7 * DAY,
      article: (notes) =>
        [
          `[fact subject_connection]: <Your sister${cite(notes, "Lena", 0)}>`,
          `[fact birthday]: <${say.iso(F.born)}${cite(notes, "Lena", 1)}>`,
          `[fact based_in]: <Lisbon${cite(notes, "Lena", 0)}>`,
          "",
          `Lena is your sister.${cite(notes, "Lena", 0)} She was born on ${say.dMy(F.born)} and lives in Lisbon.${cite(notes, "Lena", 0)}`,
          "",
          "## Birthday",
          "",
          `Born ${say.dMy(F.born)}.${cite(notes, "Lena", 1)}`,
        ].join("\n"),
    },
    {
      subject: BISCUIT,
      by: "sylo",
      ago: 9 * DAY,
      article: (notes) =>
        [
          `[fact birthday]: <${say.iso(F.biscuit)}${cite(notes, "Biscuit", 0)}>`,
          "",
          `Biscuit was born ${say.dMy(F.biscuit)}.${cite(notes, "Biscuit", 0)}`,
        ].join("\n"),
    },
    {
      subject: NORTHWIND,
      by: "sylo",
      ago: 10 * DAY,
      article: (notes) =>
        [
          `[fact since]: <${say.iso(F.job)}${cite(notes, "Northwind Labs", 0)}>`,
          "",
          `Northwind Labs is the organization you start a new job at on ${say.dMy(F.job)}.${cite(notes, "Northwind Labs", 0)}`,
        ].join("\n"),
    },
    {
      subject: PIP,
      by: "sylo",
      ago: 11 * DAY,
      article: (notes) =>
        [`[fact birthday]: <${say.iso(F.pip)}${cite(notes, "Pip", 0)}>`, "", `Pip is your Sylo, born ${say.Mdy(F.pip)}.${cite(notes, "Pip", 0)}`].join("\n"),
    },
    {
      subject: LISBON,
      by: "sylo",
      ago: 12 * DAY,
      article: (notes) =>
        [`Lisbon is where Lena lives.${cite(notes, "Lisbon", 0)} You last visited on ${say.Mdoy(F.visit)}.${cite(notes, "Lisbon", 1)}`].join("\n"),
    },
    {
      subject: JUNE_14,
      by: "sylo",
      ago: 2 * DAY,
      article: (notes) =>
        [
          `[fact date]: <--${pad(F.anniversary.m)}-${pad(F.anniversary.d)}${cite(notes, JUNE_14.name, 0)}>`,
          "",
          `Your anniversary is ${say.Md(F.anniversary)}.${cite(notes, JUNE_14.name, 0)}`,
        ].join("\n"),
    },
    {
      subject: DINNER,
      by: "sylo",
      ago: 12 * DAY,
      article: (notes) =>
        [`[fact date]: <${say.iso(F.dinner)}${cite(notes, DINNER.name, 0)}>`, "", `A board dinner on ${say.dMy(F.dinner)}.${cite(notes, DINNER.name, 0)}`].join(
          "\n",
        ),
    },
    {
      subject: FLIGHT,
      by: "sylo",
      ago: 13 * DAY,
      article: (notes) =>
        [
          `[fact date]: <${say.iso(F.flight)}${cite(notes, FLIGHT.name, 0)}>`,
          "",
          `A flight to Lisbon on ${say.dMy(F.flight)}.${cite(notes, FLIGHT.name, 0)}`,
        ].join("\n"),
    },
  ];
}

/** The sources the notes cite, as a signed-in list holds them, newest first; `now` is the clock. */
export function datesListed(now: number): ListedSource[] {
  const at = (ago: number) => now - ago;
  return [
    { source: SRC.passport, kind: "message", at: at(2 * HOUR), version: 1, state: "kept", facts: 1, anchor: { seq: 3 } },
    { source: SRC.gym, kind: "message", at: at(1 * DAY), version: 1, state: "kept", facts: 1, anchor: { seq: 5 } },
    { source: SRC.anniversary, kind: "message", at: at(2 * DAY), version: 1, state: "kept", facts: 2, anchor: { seq: 7 } },
    { source: SRC.theo, kind: "message", at: at(4 * DAY), version: 1, state: "kept", facts: 1, anchor: { seq: 9 } },
    { source: SRC.paste, kind: "import", at: at(7 * DAY), version: 1, state: "kept", facts: 1, from: "chatgpt" },
    { source: SRC.entry, kind: "entry", at: at(9 * DAY), version: 1, state: "kept", facts: 1 },
    { source: "S0000000000000000000a7", kind: "message", at: at(150 * DAY), version: 1, state: "kept", facts: 0, anchor: { seq: 1 } },
  ] as ListedSource[];
}

/** The sources a signed-in build lists, read-only: a fixed list, drawn as the live one is. */
export class DatesSources implements SourcesSource {
  readonly #state: SourcesState;

  constructor(now: number, listed: readonly ListedSource[] = datesListed(now)) {
    this.#state = { status: "ready", sources: [...listed], more: false, loadingMore: false, standing: new Map(), imports: false, count: listed.length };
  }

  /** The ids of the sources listed, for the scan. */
  static ids(): string[] {
    return datesListed(0).map((each) => each.source);
  }

  subscribe = (): (() => void) => () => {};
  getState = (): SourcesState => this.#state;
  watch = (): (() => void) => () => {};
  loadMore = (): void => {};
  refresh = (): void => {};
  read = (): void => {};
  readPart = (): Promise<{ kind: "none" }> => Promise.resolve({ kind: "none" });
  forget = (): void => {};
  settleForget = (): void => {};
  deleteBody = (): void => {};
  settleDelete = (): void => {};
  resume = (): void => {};
  settleResume = (): void => {};
}
