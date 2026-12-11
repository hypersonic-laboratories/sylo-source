/**
 * Dev, in the sample-data build only: small worlds of notes that say who they are about, to see the globe and its pages as a build
 * with a backend will draw them (./derived) long before one does. Each is a list of made-up notes and nothing else: the pages are
 * worked out from them as any notes' would be.
 *
 *   /mepedia?world=one|two|three|eight|sixty|over|none      `off` puts the samples back (../noted/use-noted `setDevPages`)
 *
 *   one     a single subject, and a note that names no one
 *   two     two subjects one note names together
 *   three   three, two of them connected
 *   eight   eight: the inner ring full and three in the second
 *   sixty   sixty, as many as the globe draws
 *   over    seventy-two: twelve are in the index only
 *   none    notes that name no one: no page but yours, so the globe is you alone at its centre
 *
 *   /mepedia/grow?grow=<n>      n made-up pages in clusters of a dozen, born one after another over 300 days, linked inside a cluster
 *                               and a few across (`growNotes`): for the growing graph's frame-time runs (300 and 1000)
 *
 * The notes read only: nothing can be done to them from here.
 */
import type { MepediaSource, NotedLine, NotedSource, NotedState } from "../noted/source";
import type { Kind } from "../types";

import type { About, AboutNote } from "./derive";
import { DerivedPages } from "./derived";
import { growNotes } from "./grow-notes";

export { growNotes };

export const PAGES_DEV_WORLDS = ["one", "two", "three", "eight", "sixty", "over", "none", "dating"] as const;
export type PagesDevWorld = (typeof PAGES_DEV_WORLDS)[number];

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** The people, places and plans the larger worlds are made of, closest first. */
const SUBJECTS: readonly (readonly [Kind, string])[] = [
  ["person", "Ana"],
  ["place", "Casa Lume"],
  ["event", "Lisbon in May"],
  ["person", "Rui"],
  ["pet", "Biscuit"],
  ["project", "Kitchen refit"],
  ["org", "Northside Dental"],
  ["interest", "Trail running"],
  ["person", "Bea"],
  ["work", "Arbour Studio"],
  ["place", "Porto"],
  ["decision", "Renting the flat out"],
  ["person", "Caio"],
  ["concept", "Slow mornings"],
  ["place", "The allotment"],
  ["person", "Dora"],
  ["event", "Bea’s wedding"],
  ["org", "City library"],
  ["interest", "Sourdough"],
  ["person", "Edu"],
  ["project", "Garden wall"],
  ["place", "Mercado da Ribeira"],
  ["person", "Filipa"],
  ["work", "Quarterly review"],
  ["interest", "Fado"],
  ["person", "Gil"],
  ["place", "Sintra"],
  ["event", "School reunion"],
  ["person", "Helena"],
  ["org", "Bike co-op"],
  ["person", "Ivo"],
  ["project", "Family tree"],
  ["place", "Praia da Ursa"],
  ["person", "Joana"],
  ["interest", "Chess"],
  ["person", "Kiko"],
  ["decision", "Selling the car"],
  ["place", "Alfama"],
  ["person", "Lia"],
  ["event", "Marathon in October"],
  ["person", "Mateus"],
  ["org", "Night school"],
  ["place", "Évora"],
  ["person", "Nuno"],
  ["project", "Podcast"],
  ["person", "Olívia"],
  ["interest", "Birdwatching"],
  ["place", "The lake house"],
  ["person", "Paulo"],
  ["pet", "Mango"],
  ["person", "Quitéria"],
  ["event", "Move to the new flat"],
  ["place", "Coimbra"],
  ["person", "Rosa"],
  ["work", "Hiring a designer"],
  ["person", "Simão"],
  ["concept", "Leaving work at work"],
  ["place", "Douro valley"],
  ["person", "Teresa"],
  ["org", "Choir"],
  ["person", "Ulisses"],
  ["place", "Tavira"],
  ["interest", "Film photography"],
  ["person", "Vera"],
  ["project", "Shed roof"],
  ["person", "Xavier"],
  ["place", "Madeira"],
  ["event", "Dora’s graduation"],
  ["person", "Yara"],
  ["org", "Vet on Rua Nova"],
  ["person", "Zé"],
  ["interest", "Open-water swimming"],
];

/** What a note says about a subject, by its kind and by which of its notes it is. */
const SAYS: Record<Kind, readonly string[]> = {
  person: ["{n} would rather be called than texted", "{n} is vegetarian", "{n}’s birthday is in March"],
  pet: ["{n} is due at the vet in spring", "{n} is walked before eight"],
  place: ["{n} is quiet on weekday mornings", "{n} is best reached by train"],
  event: ["{n} needs booking a month ahead", "{n} is still without a date"],
  project: ["{n} is waiting on a second quote", "{n} should be done before the summer"],
  decision: ["{n} is still open", "{n} is leaning yes"],
  work: ["{n} takes most of Tuesdays", "{n} is due at the end of the month"],
  org: ["{n} answers email faster than the phone", "{n} closes at five"],
  interest: ["{n} is a Sunday thing", "{n} wants better shoes"],
  concept: ["{n} matters more than it used to"],
};

/** The notes of a world of `count` subjects: the closer a subject, the more and newer its notes; some notes name the next one too. */
function notesFor(count: number, now: number): AboutNote[] {
  const notes: AboutNote[] = [];
  for (let at = 0; at < count; at++) {
    const [kind, name] = SUBJECTS[at] as readonly [Kind, string];
    const says = SAYS[kind];
    // three notes for the closest few, two for the next, one for the rest
    const many = at < 3 ? 3 : at < 12 ? 2 : 1;
    for (let n = 0; n < many; n++) {
      const about: About[] = [{ kind, name }];
      // every third subject's first note names its neighbour as well: a connection
      const next = SUBJECTS[at + 1];
      if (n === 0 && at % 3 === 0 && at + 1 < count && next !== undefined) about.push({ kind: next[0], name: next[1] });
      // and a few name a subject further out, so the rings are tied across
      const far = SUBJECTS[at + 7];
      if (n === 1 && at % 4 === 1 && at + 7 < count && far !== undefined) about.push({ kind: far[0], name: far[1] });
      notes.push({
        id: `w${at}-${n}`,
        text: (says[n % says.length] as string).replace("{n}", name),
        at: now - (at * 2 + n * 9) * DAY - (at + 1) * HOUR,
        about,
      });
    }
  }
  return notes;
}

/** Notes that name no one: yours. */
function yours(now: number): AboutNote[] {
  return [
    { id: "y0", text: "Takes coffee black", at: now - 2 * HOUR },
    { id: "y1", text: "Would rather fly in the morning", at: now - 3 * DAY },
    { id: "y2", text: "Keeps Sunday mornings free", at: now - 11 * DAY },
  ];
}

/** The three subjects the smallest worlds share. */
const SUBJECT = {
  ana: { kind: "person", name: "Ana" },
  casa: { kind: "place", name: "Casa Lume" },
  lisbon: { kind: "event", name: "Lisbon in May" },
} as const satisfies Record<string, About>;

/** The person's name in the `dating` world: its notes say them by name, as kept. */
const DATING_PERSON = "Jack";

/**
 * Facts about people, with the organisation each names only as context: a woman met on Hinge, a coworker at Stripe, a sister who now works at
 * Stripe. Each person is a page, and neither organisation is one. Written by your Sylo, as the sweep keeps them.
 */
function datingNotes(now: number): AboutNote[] {
  const medlyn: About = { kind: "person", name: "Medlyn" };
  const hinge: About = { kind: "org", name: "Hinge" };
  const ben: About = { kind: "person", name: "Ben" };
  const stripe: About = { kind: "org", name: "Stripe" };
  const ana: About = { kind: "person", name: "Ana" };
  return [
    {
      id: "d0",
      by: "sylo",
      importance: 90,
      at: now - 2 * HOUR,
      text: `The woman ${DATING_PERSON} has been seeing from Hinge, four or five times, is named Medlyn.`,
      about: [medlyn, hinge],
      relation: "knows",
    },
    {
      id: "d1",
      by: "sylo",
      importance: 60,
      at: now - 2 * DAY,
      text: `${DATING_PERSON}'s coworker at Stripe, Ben, is moving to the Dublin office in March.`,
      about: [ben, stripe],
      relation: "knows",
    },
    { id: "d2", by: "sylo", importance: 90, at: now - 6 * DAY, text: `Ana is ${DATING_PERSON}'s sister.`, about: [ana], relation: "sibling" },
    { id: "d3", by: "sylo", importance: 50, at: now - 9 * DAY, text: "Ana now works at Stripe.", about: [ana, stripe] },
    ...yours(now).slice(0, 1),
  ];
}

/** The notes of a dev world at `now`. A stand-in world is all pages, so its notes count as the person's own (./worthy). */
export function devNotes(world: PagesDevWorld, now: number): AboutNote[] {
  return worldNotes(world, now).map((note) => (note.about === undefined ? note : { by: "you", ...note }));
}

function worldNotes(world: PagesDevWorld, now: number): AboutNote[] {
  switch (world) {
    case "none":
      return yours(now);
    case "one":
      return [...notesFor(1, now), ...yours(now).slice(0, 1)];
    case "two":
      return [
        { id: "t0", text: "Ana likes the back room at Casa Lume", at: now - 5 * HOUR, about: [SUBJECT.ana, SUBJECT.casa] },
        { id: "t1", text: "Ana is vegetarian", at: now - 6 * DAY, about: [SUBJECT.ana] },
      ];
    case "three":
      return [
        { id: "t0", text: "Ana likes the back room at Casa Lume", at: now - 5 * HOUR, about: [SUBJECT.ana, SUBJECT.casa] },
        { id: "t1", text: "Ana is vegetarian", at: now - 6 * DAY, about: [SUBJECT.ana] },
        { id: "t2", text: "Lisbon in May needs booking a month ahead", at: now - 2 * DAY, about: [SUBJECT.lisbon] },
        ...yours(now).slice(0, 2),
      ];
    case "eight":
      return [...notesFor(8, now), ...yours(now)];
    case "sixty":
      return [...notesFor(60, now), ...yours(now)];
    case "over":
      return [...notesFor(72, now), ...yours(now)];
    case "dating":
      return datingNotes(now);
  }
}

/** The world's notes as the list of notes draws them: read only, all at once. */
function listOf(notes: readonly AboutNote[]): NotedSource {
  const lines: NotedLine[] = [...notes]
    .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))
    .map((note) => ({ id: note.id, text: note.text, at: note.at, by: "sylo", ...(note.changed === undefined ? {} : { changed: note.changed }) }));
  const state: NotedState = { status: "ready", lines, more: false, total: lines.length };
  return { subscribe: () => () => undefined, getState: () => state, loadMore: () => undefined, refresh: () => Promise.resolve() };
}

/** Mepedia on a dev world: its notes as the list, and the pages they make. No sample page is among them (`hasPages` is the samples'). */
export function standInPages(world: PagesDevWorld, now: number): MepediaSource {
  const notes = devNotes(world, now);
  const pages = new DerivedPages(
    { subscribe: () => () => undefined, getNotes: () => notes },
    () => now,
    undefined,
    world === "dating" ? DATING_PERSON : undefined,
  );
  return { noted: listOf(notes), hasPages: false, pages };
}

// ───────────────────────────────────────────── a world grown for the growing graph

/** `grow-<n>` as a dev world's name: n pages (see `growNotes`). */
export const GROW_WORLD = /^grow-(\d{1,4})$/;

/** Mepedia on a grown world of `count` pages. */
export function standInGrow(count: number, now: number): MepediaSource {
  const notes = [...growNotes(count, now), ...yours(now)].map((note) => (note.about === undefined ? note : { by: "you" as const, ...note }));
  const pages = new DerivedPages({ subscribe: () => () => undefined, getNotes: () => notes }, () => now);
  return { noted: listOf(notes), hasPages: false, pages };
}
