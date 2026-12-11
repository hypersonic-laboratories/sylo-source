/**
 * Dev, in the sample-data build only: `/mepedia/you?world=live-imported`, the person's own page the day a paste from another assistant was brought
 * in. Sixty made-up facts on their page (most from the paste, a few from the main chat), their family each on a page of their own (a wife, a son, a
 * daughter, a mother, each told of the person by name) and a dog, and the page's article still the one every account starts with: a two-sentence lead and the day they started.
 * To see a page of many facts read compactly, the family in the box, and the article that says it is short for what is kept.
 *
 * Every name and fact here is made up. Nothing here runs outside the sample-data build, which no shipped app is (api/config.ts).
 */

import { seedNotes, youArticle } from "@sylo/mepedia/seed";
import type { ListedSource, NoteSubject } from "@sylo/protocol/client/frames";

import type { PretendNotes, PretendPage } from "../pages/pretend-pages";
import type { PretendNote } from "./pretend";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The paste, and the chat message a few of the facts came from. */
export const IMPORTED_SRC = { paste: "S0000000000000000000d1", chat: "S0000000000000000000d2" } as const;

/**
 * The person's name, which the family's facts say them by: a fact is kept of the person in the third person ("Lena Hart is Sam's wife"), as the
 * real pipeline keeps it (@sylo/mepedia/person-voice). Give this name as yours (Settings, Your name) to see the family in the box.
 */
const PERSON = "Sam";

/** The day the account started, as the seed notes and the article say it. */
const STARTED = "2026-11-03";

const LENA: NoteSubject = { name: "Lena Hart", kind: "person" };
const THEO: NoteSubject = { name: "Theo Hart", kind: "person" };
const IVY: NoteSubject = { name: "Ivy Hart", kind: "person" };
const ROSA: NoteSubject = { name: "Rosa Hart", kind: "person" };
const PEPPER: NoteSubject = { name: "Pepper", kind: "pet" };

/** What the paste said of the person: goals, work, money, health, interests and tastes, as another assistant's memory lists them. */
const PASTED = [
  "Wants to run a half marathon next spring",
  "Prefers window seats on long flights",
  "Works as a structural engineer at a mid-sized firm",
  "Is saving for a deposit on a bigger flat",
  "Likes strong black coffee in the morning",
  "Wants to start a small woodworking business on the side",
  "Reads mostly history and science books",
  "Swims twice a week before work",
  "Prefers short meetings with a written agenda",
  "Is learning Portuguese with an app every evening",
  "Keeps a monthly budget in a spreadsheet",
  "Wants to pay off the car loan by next summer",
  "Loves hiking in the hills on weekends",
  "Is trying to sleep before 11 PM on weeknights",
  "Plays five-a-side football on Thursdays",
  "Prefers cooking at home over eating out",
  "Has asked for a beginner strength routine",
  "Wants to visit Japan with the family",
  "Is interested in timber-frame construction",
  "Uses a standing desk at home",
  "Likes jazz, especially old Blue Note records",
  "Is considering a part-time master’s degree",
  "Prefers email over phone calls for work",
  "Volunteers at the community garden once a month",
  "Wants to build an emergency fund of six months",
  "Is allergic to cats",
  "Prefers practical gifts over surprises",
  "Wants to learn to sail",
  "Keeps a journal most evenings",
  "Is mentoring two junior engineers",
  "Likes to plan trips months ahead",
  "Has been cutting down on sugar",
  "Wants the kids to learn a second language",
  "Invests a small amount each month in index funds",
  "Prefers trains over planes for short trips",
  "Is building a bookshelf for the living room",
  "Likes board games on Sunday evenings",
  "Wants to take a career break within five years",
  "Stretches for ten minutes after every run",
  "Prefers dark mode in every app",
  "Is planning a garden shed this autumn",
  "Listens to podcasts about architecture",
  "Wants to write a short guide to home repairs",
  "Prefers paper notebooks for planning",
  "Is nervous about public speaking",
  "Likes spicy food, especially Thai curries",
  "Wants to retire somewhere near the coast",
  "Has a check-up with the GP every spring",
  "Is teaching Theo to ride a bike",
  "Prefers quiet cafés for working",
  "Wants to read fifty books this year",
  "Likes to fix things rather than replace them",
  "Is cutting back on screen time at night",
  "Wants to host a family dinner every month",
] as const;

/** What the main chat added, the same day. */
const SAID = [
  "Has a dentist appointment on Friday",
  "Wants reminders to call Rosa on Sundays",
  "Prefers the aisle seat on short flights",
  "Is picking up Ivy from school on Wednesdays",
] as const;

/** Notes for the `imported` world, newest first: the family's, the chat's, the paste's, then the two the account started with. */
export function importedNotes(): PretendNote[] {
  const seed = seedNotes(STARTED)?.you;
  const paste = { source: IMPORTED_SRC.paste };
  const chat = { source: IMPORTED_SRC.chat };
  const family: PretendNote[] = [
    { text: `Lena Hart is ${PERSON}'s wife`, ago: 1 * HOUR, importance: 85, about: [LENA], sources: [paste] },
    { text: "Lena Hart teaches piano at the music school", ago: 1 * HOUR, importance: 50, about: [LENA], sources: [paste] },
    { text: `Theo Hart is ${PERSON}'s son, and he is nine`, ago: 1 * HOUR, importance: 85, about: [THEO], sources: [paste] },
    { text: `Ivy Hart is ${PERSON}'s daughter, and she is six`, ago: 1 * HOUR, importance: 85, about: [IVY], sources: [paste] },
    { text: `Rosa Hart is ${PERSON}'s mother and lives nearby`, ago: 1 * HOUR, importance: 70, about: [ROSA], sources: [paste] },
    { text: `Pepper is ${PERSON}'s dog, a three-year-old spaniel`, ago: 1 * HOUR, importance: 50, about: [PEPPER], sources: [paste] },
  ];
  return [
    ...family,
    ...SAID.map((text): PretendNote => ({ text, ago: 30 * 60_000, importance: 50, sources: [chat] })),
    ...PASTED.map((text): PretendNote => ({ text, by: "import", ago: 1 * HOUR, importance: 50, sources: [paste] })),
    ...(seed === undefined
      ? []
      : [{ text: seed.role, ago: 14 * DAY, importance: 85 }, ...(seed.started === undefined ? [] : [{ text: seed.started, ago: 14 * DAY, importance: 50 }])]),
  ];
}

/** The person's page as every account's starts: the seed's article, citing the two notes it was written from. */
export function importedPages(): PretendPage[] {
  return [
    {
      subject: "you",
      by: "sylo",
      ago: 14 * DAY,
      article: (notes: PretendNotes) => {
        // the two seed notes are the last of the unfiled ones, the role before the day
        const unfiled = notes.unfiled();
        const role = unfiled.at(-2) ?? 0;
        const started = unfiled.at(-1) ?? 0;
        return youArticle(STARTED, { role, started }) ?? "";
      },
    },
  ];
}

/** The paste and the chat message, as a signed-in list holds them. */
export function importedListed(now: number): ListedSource[] {
  return [
    {
      source: IMPORTED_SRC.paste,
      kind: "import",
      at: now - 1 * HOUR,
      version: 1,
      state: "kept",
      facts: PASTED.length + 6,
      status: { phase: "done", title: "Imported a paste" },
    },
    { source: IMPORTED_SRC.chat, kind: "message", at: now - 30 * 60_000, version: 1, state: "kept", facts: SAID.length, anchor: { seq: 3 } },
  ] as ListedSource[];
}
