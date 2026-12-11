/**
 * Dev states for a signed-in build's Mepedia (`/mepedia?noted=<name>`, the sample-data build only): the globe and the list on notes
 * shaped as your Sylo's real ones, without signing in. The globe is in front, as it is for everyone; /notes?noted=<name> opens the notes sheet over it
 * (All notes pressed), where most of these states are about. A pretend session stands in for the live one: src/core's real chat store over a socket that
 * never touches the network, with the live source (./live) linked to it exactly as a session links it, so every word, press and frame
 * goes through the code a signed-in person's does. The pretend Sylo on the far end (./pretend) answers the way the real one does.
 *
 *   listed     fourteen notes: this week, earlier months, last year; yours, your Sylo's and brought in; with topics and without
 *   one        a single note (no search, no filters)
 *   empty      nothing noted yet
 *   more       a hundred and thirty notes, fifty at a time
 *   grows      your Sylo notes something new every few seconds, corrects one, forgets one
 *   slow       every answer takes a while: Forgetting…
 *   silent     ops are never answered: "still waiting", and nothing is said to have happened
 *   changed    a note changes at your Sylo just before a removal of it arrives
 *   full       your Sylo keeps as many notes as it can
 *   tight      your Sylo has room for sixty more notes: a long import fills it part-way
 *   leaves     your Sylo holds back any imported line with "health" in it, as a topic it was told to leave out
 *   refuses    your Sylo turns every change down for now
 *   offline    the connection drops for good a moment after the list shows
 *   returns    the connection drops a moment after the list shows, and is back fifteen seconds later (changes made meanwhile are kept, then sent)
 *   unread     a connection that never opens
 *   loading    connected, and the list never answers
 *   busy       the first read is turned down; Try again lands
 *   sealed     your Sylo is sealed, with no keys
 *   older      a Sylo that can't list its notes
 *   filed      most notes say who or what they are about (up to three subjects, of every group of kinds); a few name none
 *   unfiled    an import comes in, and your Sylo can't file it by who or what each line is about: "File them again" (the rest file it)
 *   history    about a thousand filed notes over a year and a half, of every kind, a few sensitive: the growth screen's long timeline
 *
 * And the globe on the same pretend session (`standInGlobe`, from `/mepedia?world=live-…`, ../noted/use-noted): the pages a build with a
 * backend works out from these notes (../pages/noted), so the globe, its page, its panel and its article can be
 * forgotten and put back through the live source as a signed-in person's are.
 *
 * And the pages your Sylo writes, on the same pretend session (`standInWritten`, from `/mepedia?world=live-written|refuses|changed|removed`):
 * Ana Souza's page has a written article (rows, a lead, sections, citations of her notes and of one of your messages, two parts yours);
 * SickKids Hospital's has an About your Sylo read from the web, its references under "From the web"; the other pages are their notes,
 * and can be written. `refuses`: every save is turned down for a citation of a note your Sylo doesn't
 * keep. `changed`: another device writes Ana's page just before your save arrives. `removed`: another device removes her article a few
 * seconds in. `owner` (`live-owner`): Dora Reis, with seven friends (a Connections group past five, so "Show all 7"), her company, a place,
 * an event and a pet, and your Sylo's own page, each with a written article and its History. `imported` (`live-imported`): your page the day a
 * paste was brought in, sixty facts under the seed's two-sentence article, and a wife, two children, a mother and a dog on pages of their own (./dev-imported).
 *
 * Press the screen's own controls to play any of them on. `globalThis.__syloNotesDev` (dev) holds the pretend Sylo, to make it note,
 * correct or forget something from the console, and `asked()`, the notes frames the app has sent. Nothing here runs outside the
 * sample-data build, which no shipped app is (api/config.ts).
 */
import { citationsIn } from "@sylo/mepedia/sentences";
import { LABELS_MINOR, NOTE_SUBJECTS_MINOR, NOTES_MINOR, type NoteSubject, SOURCES_MINOR } from "@sylo/protocol/client/frames";

import { ChatStore } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { clockNow } from "@/features/things/time";

import { LiveKeeping } from "../keeping/live";
import { ArticlePages } from "../pages/articles";
import { DRAWN, pageId } from "../pages/derive";
import { growNotes } from "../pages/grow-notes";
import { LivePages } from "../pages/live";
import { NotedPages } from "../pages/noted";
import { type PretendNotes, type PretendPage, PretendPages } from "../pages/pretend-pages";
import { DATE_FIXTURES, DatesSources, datesNotes, datesPages } from "./dev-dates";
import { factsListed, factsNotes, factsPages } from "./dev-facts";
import { importedListed, importedNotes, importedPages } from "./dev-imported";
import { kindArticle, ownerNotes, ownerPages } from "./dev-owner";
import { pretendQuotesChat, quotesListed, quotesNotes } from "./dev-quotes";
import { savedListed, savedNotes } from "./dev-saved";
import { handOver } from "./hand-over";
import { LiveNoted } from "./live";
import { type PretendNote, type PretendOptions, PretendSylo } from "./pretend";
import type { MepediaSource } from "./source";

export const NOTES_DEV_STATES = [
  "listed",
  "one",
  "empty",
  "more",
  "grows",
  "slow",
  "silent",
  "changed",
  "full",
  "tight",
  "leaves",
  "refuses",
  "offline",
  "returns",
  "unread",
  "loading",
  "busy",
  "sealed",
  "older",
  "filed",
  "unfiled",
  "history",
] as const;
export type NotesDevState = (typeof NOTES_DEV_STATES)[number];

const MINUTE = 60_000;
const RETURNS_AFTER = 15_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Notes for the dev states: today, this week, earlier months and last year; short, long and of several lines; yours and brought in. */
export function devNotes(count = 14): PretendNote[] {
  const written: Omit<PretendNote, "ago">[] = [
    { text: "Prefers the aisle seat on long flights", topic: "Travel" },
    { text: "The dentist is Dr Osei, on Mill Road. Appointments are easiest on Tuesday mornings.", topic: "Health" },
    { text: "Ana’s birthday is 12 May", topic: "Family" },
    { text: "Allergic to penicillin", by: "you", topic: "Health" },
    {
      text: "For the Lisbon trip:\n  flights are booked for the 3rd\n  the flat is in Alfama, check-in after 3 PM\n  still to do: travel insurance",
      topic: "Travel",
    },
    { text: "Works from home on Fridays", by: "import", from: "file", batch: "dev-import" },
    { text: "Takes coffee black, and tea with milk", by: "import", from: "file", batch: "dev-import" },
    { text: "Maya’s cello lessons are on Wednesdays at 4:30 PM", topic: "Family" },
    { text: "The car’s inspection is due in March" },
    {
      text: "Asked to keep replies short in the morning and to hold anything that isn’t urgent until after nine, when the school run is done and there is time to read properly.",
    },
    { text: "Sam’s partner is called Jo", topic: "Family" },
    { text: "The landlord’s agency closes at 5 PM on weekdays", by: "you", topic: "Home" },
    { text: "Reads on the train, so long articles are welcome then" },
    { text: "The spare key is with the neighbour at number 14", topic: "Home" },
  ];
  // today (three), yesterday, three days ago, six days ago, then weeks, months and a year back
  const ago = [
    20 * MINUTE,
    2 * HOUR,
    5 * HOUR,
    DAY + HOUR,
    3 * DAY,
    6 * DAY,
    6 * DAY + HOUR,
    12 * DAY,
    20 * DAY,
    45 * DAY,
    46 * DAY,
    80 * DAY,
    200 * DAY,
    400 * DAY,
  ];
  return Array.from({ length: count }, (_, i) => {
    const words = written[i % written.length] as Omit<PretendNote, "ago">;
    const back = i < ago.length ? (ago[i] as number) : (ago[ago.length - 1] as number) + (i - ago.length + 1) * 3 * DAY;
    return { ...words, ago: back, ...(i >= written.length ? { text: `${words.text} (${i + 1})` } : {}) };
  });
}

/**
 * `history`: a year and a half of filed notes, a few new pages most days and a few more lately, of every kind, a few of them sensitive: the
 * growth screen's long timeline (`growNotes` over 540 days).
 */
export function devHistory(now = Date.now()): PretendNote[] {
  return growNotes(520, now, 540)
    .sort((a, b) => a.at - b.at)
    .map((note, i) => ({
      text: note.text,
      ago: Math.max(MINUTE, now - note.at),
      about: (note.about ?? []).map((subject) => ({ name: subject.name, kind: subject.kind })),
      ...(note.importance === undefined ? {} : { importance: note.importance }),
      ...(i % 41 === 40 ? { sensitive: true as const } : {}),
    }));
}

/** Who or what each of `devNotes`' fourteen is about, in their order: some name none, some three. */
const DEV_ABOUT: readonly (NoteSubject[] | undefined)[] = [
  undefined,
  [{ name: "Dr Osei", kind: "person" }],
  [{ name: "Ana", kind: "person" }],
  undefined,
  [
    { name: "Lisbon trip", kind: "event" },
    { name: "Lisbon", kind: "place" },
    { name: "Alfama", kind: "place" },
  ],
  [{ name: "Working from home", kind: "work" }],
  undefined,
  [
    { name: "Maya", kind: "person" },
    { name: "Cello", kind: "interest" },
  ],
  [{ name: "Car inspection", kind: "project" }],
  undefined,
  [
    { name: "Sam", kind: "person" },
    { name: "Jo", kind: "person" },
  ],
  [{ name: "Harbour Lettings", kind: "org" }],
  [{ name: "Reading", kind: "interest" }],
  [{ name: "Biscuit", kind: "pet" }],
];

/** Who or what a filing of an import says a line is about, in the dev states: the people, places and things it names of these. */
const DEV_FILES: readonly NoteSubject[] = [
  { name: "Pepper", kind: "pet" },
  { name: "Toronto", kind: "place" },
  { name: "Trinity Bellwoods", kind: "place" },
  { name: "Maya", kind: "person" },
  { name: "Lisbon", kind: "place" },
  { name: "Half marathon", kind: "event" },
  { name: "Cello", kind: "interest" },
];

function devFiles(line: string): NoteSubject[] | undefined {
  const about = DEV_FILES.filter((subject) => line.toLowerCase().includes(subject.name.toLowerCase())).slice(0, 3);
  return about.length === 0 ? undefined : about;
}

/** `devNotes` saying who or what they are about, as `DEV_ABOUT` has it. */
export function devFiled(): PretendNote[] {
  return devNotes().map((note, i) => {
    const about = DEV_ABOUT[i % DEV_ABOUT.length];
    return about === undefined ? note : { ...note, about };
  });
}

function optionsOf(state: NotesDevState): Partial<PretendOptions> {
  switch (state) {
    case "filed":
      return { notes: devFiled() };
    case "one":
      return { notes: devNotes(1) };
    case "empty":
      return { notes: [] };
    case "more":
      return { notes: devNotes(130) };
    case "history":
      return { notes: devHistory() };
    case "slow":
      return { notes: devNotes(), after: 1800 };
    case "full":
      return { notes: devNotes(), cap: 14 };
    case "tight":
      return { notes: devNotes(), cap: 14 + 60 };
    case "leaves":
      return { notes: devNotes(), keeping: { leaveOut: ["health"] } };
    case "sealed":
      return { notes: devNotes(), sealed: true };
    case "older":
      return { notes: devNotes(), minor: NOTES_MINOR - 1 };
    default:
      return { notes: devNotes() };
  }
}

/** Stands a pretend session up for `state`: its live source, and the pages its notes make (the globe in front). */
export function standInNotes(state: NotesDevState): MepediaSource {
  // the newest Sylo, as a signed-in build reaches today: it takes who or what a note is about, and files an import (but `older`'s)
  // the connection that drops takes importance, so what is asked of a fact while it is down can be shown
  const minor = state === "offline" || state === "returns" ? SOURCES_MINOR : LABELS_MINOR;
  const sylo = new PretendSylo({ now: () => Date.now(), after: 250, minor, files: devFiles, ...optionsOf(state) });
  if (state === "unfiled") sylo.labelMisses = () => true;
  let opens = 0;
  let droppedAt = Number.POSITIVE_INFINITY;
  if (state === "loading") sylo.mute = (frame) => frame.type === "notes_list";
  if (state === "silent") sylo.mute = (frame) => frame.type !== "notes_list";
  if (state === "refuses") sylo.refuse = (frame) => (frame.type === "notes_list" ? undefined : "busy");
  if (state === "busy") {
    let asked = 0;
    sylo.refuse = (frame) => (frame.type === "notes_list" && asked++ === 0 ? "busy" : undefined);
  }
  if (state === "changed") {
    // the note changes at your Sylo just before its removal arrives, once for each note
    const touched = new Set<number>();
    sylo.refuse = (frame) => {
      const named = frame.type === "notes_remove" ? frame.notes?.[0]?.note : undefined;
      if (named !== undefined && !touched.has(named)) {
        touched.add(named);
        const now = sylo.notes.find((note) => note.note === named);
        if (now !== undefined) sylo.elsewhereCorrects(named, `${now.text} (as changed on another device)`);
      }
      return undefined;
    };
  }
  const chat = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const nth = opens++;
      const socket = sylo.socket();
      const opensAtAll =
        state !== "unread" && (state !== "offline" || nth === 0) && (state !== "returns" || nth === 0 || Date.now() - droppedAt >= RETURNS_AFTER);
      // after the store has taken it: a connection opens a moment later, as a real one does (one that never opens fails every time)
      setTimeout(() => (opensAtAll ? socket.open() : socket.drop()), nth === 0 ? 30 : 300);
      if ((state === "offline" || state === "returns") && nth === 0) {
        setTimeout(() => {
          droppedAt = Date.now();
          socket.drop();
        }, 2500);
      }
      return socket;
    },
  });
  if (state === "grows") {
    let n = 0;
    setInterval(() => {
      n += 1;
      if (n % 5 === 3) {
        const newest = sylo.notes[0];
        if (newest !== undefined) sylo.syloCorrects(newest.note, `${newest.text} (corrected)`);
      } else if (n % 5 === 4) {
        const newest = sylo.notes[0];
        if (newest !== undefined) sylo.syloForgets(newest.note);
      } else sylo.syloNotes(`Noted since you opened this (${n})`, n % 2 === 0 ? "Since" : undefined);
    }, 4000);
  }
  const noted = new LiveNoted({ newId, handOver });
  noted.link(chat);
  // the setting for what your Sylo keeps comes over the same pretend session: the list's own sentence reads it, and its page changes it
  const keeping = new LiveKeeping({ newId });
  keeping.link(chat);
  chat.start();
  (globalThis as { __syloNotesDev?: unknown }).__syloNotesDev = { sylo, asked: () => sylo.asked };
  return { noted, hasPages: false, pages: new NotedPages(noted), brings: noted, keeping };
}

/**
 * The globe over a pretend session holding `notes`: the live source, the setting beside it, and the pages its notes make, with nothing
 * stood in between them and the screens. `after`: how long each answer takes (a slow one shows the globe's bones while every note is read).
 */
export function standInGlobe(notes: readonly PretendNote[], after = 250): MepediaSource {
  const sylo = new PretendSylo({ now: () => Date.now(), after, minor: NOTE_SUBJECTS_MINOR, notes: [...notes] });
  const chat = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const socket = sylo.socket();
      setTimeout(() => socket.open(), 30);
      return socket;
    },
  });
  const noted = new LiveNoted({ newId, handOver });
  noted.link(chat);
  const keeping = new LiveKeeping({ newId });
  keeping.link(chat);
  chat.start();
  (globalThis as { __syloNotesDev?: unknown }).__syloNotesDev = { sylo, asked: () => sylo.asked };
  return { noted, hasPages: false, pages: new NotedPages(noted), brings: noted, keeping };
}

/**
 * The guide's dev states for the globe being born (features/onboarding/guide, `?state=born-…`): a new person's Sylo, with nothing kept yet,
 * that files an import as each says, and the pages its notes make. The guide brings `BIRTH_LINES` in through Mepedia's real import, so the
 * filing, the guide's gate and the moment all run as a signed-in person's do.
 *
 *   few       the sample reply's nine lines, filed under the seven people, places and things they name
 *   one       the same, filed under Pepper alone
 *   many      forty-eight lines, each under two or three of sixty names: a full globe, the far side crowded
 *   nothing   the nine lines, and a filing that names no one
 *   failed    the nine lines, and a filing your Sylo can't make
 */
export const BIRTH_DEV_STATES = ["few", "one", "many", "nothing", "failed"] as const;
export type BirthDevState = (typeof BIRTH_DEV_STATES)[number];

/** Sixty people, places and things for `many`, of every kind. */
const MANY: readonly NoteSubject[] = (
  [
    ["Maya", "person"],
    ["Lisbon", "place"],
    ["Pepper", "pet"],
    ["Toronto", "place"],
    ["Half marathon", "event"],
    ["Cello", "interest"],
    ["Arbour Studio", "work"],
    ["Sam", "person"],
    ["Jo", "person"],
    ["Trinity Bellwoods", "place"],
    ["Kitchen refit", "project"],
    ["Northside Dental", "org"],
    ["Dr Osei", "person"],
    ["Bea", "person"],
    ["Porto", "place"],
    ["Sourdough", "interest"],
    ["Renting the flat out", "decision"],
    ["Slow mornings", "concept"],
    ["Rui", "person"],
    ["The allotment", "place"],
    ["Bea’s wedding", "event"],
    ["City library", "org"],
    ["Garden wall", "project"],
    ["Quarterly review", "work"],
    ["Fado", "interest"],
    ["Gil", "person"],
    ["Sintra", "place"],
    ["School reunion", "event"],
    ["Helena", "person"],
    ["Climbing", "interest"],
    ["Ines", "person"],
    ["Alfama", "place"],
    ["Biscuit", "pet"],
    ["Northwind", "org"],
    ["Moving house", "decision"],
    ["Stoicism", "concept"],
    ["Joana", "person"],
    ["Mercado da Ribeira", "place"],
    ["Book club", "event"],
    ["Pottery", "interest"],
    ["Kai", "person"],
    ["High Park", "place"],
    ["Wedding speech", "project"],
    ["Harbour Lettings", "org"],
    ["Design review", "work"],
    ["Lena", "person"],
    ["Montreal", "place"],
    ["Cycling", "interest"],
    ["Marco", "person"],
    ["Kensington Market", "place"],
    ["Tax return", "project"],
    ["Nora", "person"],
    ["Algarve", "place"],
    ["Yoga", "interest"],
    ["Omar", "person"],
    ["Ottawa", "place"],
    ["Birthday dinner", "event"],
    ["Priya", "person"],
    ["Distillery District", "place"],
    ["Photography", "interest"],
  ] as const
).map(([name, kind]) => ({ name, kind }));

/** What each state brings in: the sample reply, or forty-eight lines that each name two or three of `MANY`. */
export function birthLines(state: BirthDevState): string {
  if (state !== "many") return SAMPLE_REPLY;
  return Array.from({ length: 48 }, (_, k) => {
    const named = manyOf(k).map((subject) => subject.name);
    return `- Talked about ${named.join(" and ")} (${k + 1})`;
  }).join("\n");
}

/** Line k of `many`: two or three names, the first ones most often, so the pages have scores apart and connections between them. */
function manyOf(k: number): NoteSubject[] {
  const a = MANY[k % MANY.length] as NoteSubject;
  const b = MANY[(k * 7 + 3) % Math.min(MANY.length, 15 + k)] as NoteSubject;
  const c = k % 3 === 0 ? (MANY[(k + 12 + (k % 5)) % MANY.length] as NoteSubject) : undefined;
  return [a, b, ...(c ? [c] : [])].filter((s, i, all) => all.findIndex((o) => o.name === s.name) === i);
}

/** The sample reply Import's dev link pastes (./sample-import), as a person's own would read. */
const SAMPLE_REPLY = `- Prefers aisle seats on long flights
- Has a dog named Pepper, a two-year-old beagle
- Is training for a half marathon in the spring
- Works as a product designer at a small studio
- Lives in Toronto, near Trinity Bellwoods
- Loves Portuguese food, especially bifanas
- Has a health check-up every May
- Is learning to play the cello
- Sister Maya lives in Lisbon`;

/** Stands a new person's Sylo up for the globe being born: nothing kept, an import filed as `state` says, and the pages over its notes. */
export function standInBirth(state: BirthDevState): MepediaSource {
  const files =
    state === "nothing"
      ? () => undefined
      : state === "one"
        ? (line: string) => (line.includes("Pepper") ? [{ name: "Pepper", kind: "pet" as const }] : undefined)
        : state === "many"
          ? (line: string) => {
              const k = Number(line.match(/\((\d+)\)$/)?.[1] ?? 0) - 1;
              return k >= 0 ? manyOf(k) : undefined;
            }
          : devFiles;
  // a filing takes a moment, as a real one's model calls do: long enough to see the guide wait on it
  const sylo = new PretendSylo({ now: () => Date.now(), after: 400, minor: LABELS_MINOR, files, notes: [] });
  if (state === "failed") sylo.labelMisses = () => true;
  const chat = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const socket = sylo.socket();
      setTimeout(() => socket.open(), 30);
      return socket;
    },
  });
  const noted = new LiveNoted({ newId, handOver });
  noted.link(chat);
  const keeping = new LiveKeeping({ newId });
  keeping.link(chat);
  chat.start();
  (globalThis as { __syloNotesDev?: unknown }).__syloNotesDev = { sylo, asked: () => sylo.asked };
  return { noted, hasPages: false, pages: new NotedPages(noted), brings: noted, keeping };
}

/** The worlds of the pages your Sylo writes (`?world=live-<name>`). */
export const WRITTEN_DEV_WORLDS = ["written", "refuses", "changed", "removed", "kinds", "dates", "facts", "owner", "quotes", "saved", "imported"] as const;
export type WrittenDevWorld = (typeof WRITTEN_DEV_WORLDS)[number];

const ANA_SOUZA: NoteSubject = { name: "Ana Souza", kind: "person" };
const CASA_LUME: NoteSubject = { name: "Casa Lume", kind: "place" };
const LUMEN: NoteSubject = { name: "Lumen Works", kind: "org" };
const BISCUIT: NoteSubject = { name: "Biscuit", kind: "pet" };
const SICKKIDS: NoteSubject = { name: "SickKids Hospital", kind: "place" };

/** Notes for the written worlds, newest first: Ana's five, the places and things they name, a hospital's two, and one of yours. */
export function writtenNotes(): PretendNote[] {
  return [
    { text: "Ana likes the back room at Casa Lume", ago: 5 * HOUR, about: [ANA_SOUZA, CASA_LUME] },
    { text: "The kids’ check-ups are at SickKids Hospital", ago: 1 * DAY, about: [SICKKIDS] },
    { text: "SickKids Hospital parking is on Elizabeth Street", ago: 4 * DAY, about: [SICKKIDS] },
    { text: "Casa Lume takes bookings by phone only", ago: 2 * DAY, about: [CASA_LUME] },
    { text: "Ana is a product designer at Lumen Works", ago: 3 * DAY, about: [ANA_SOUZA, LUMEN] },
    { text: "Ana lives in Porto with Biscuit, her dog", ago: 5 * DAY, about: [ANA_SOUZA, BISCUIT] },
    { text: "Ana is vegetarian", ago: 6 * DAY, about: [ANA_SOUZA] },
    { text: "Lumen Works moved to the old tram depot", ago: 8 * DAY, about: [LUMEN] },
    { text: "Ana’s birthday is 12 May", by: "you", ago: 20 * DAY, about: [ANA_SOUZA] },
    { text: "Takes coffee black", by: "you", ago: 30 * DAY },
  ];
}

/** One subject of each kind, each named by a single fact, for the `kinds` world: every kind's info box on one page's worth of data. */
const KIND_SUBJECTS = {
  ana: { name: "Ana Souza", kind: "person" },
  biscuit: { name: "Biscuit", kind: "pet" },
  casa: { name: "Casa Lume", kind: "place" },
  lumen: { name: "Lumen Works", kind: "org" },
  trip: { name: "Porto trip", kind: "event" },
  atlas: { name: "Atlas", kind: "project" },
  lisbon: { name: "Moving to Lisbon", kind: "decision" },
  dune: { name: "Dune", kind: "work" },
  pottery: { name: "Pottery", kind: "interest" },
  interest: { name: "Compound interest", kind: "concept" },
} as const satisfies Record<string, NoteSubject>;

/** A single fact for each subject of the `kinds` world, and one for you. */
export function kindsNotes(): PretendNote[] {
  const k = KIND_SUBJECTS;
  return [
    { text: "Ana is my oldest friend", ago: 1 * HOUR, about: [k.ana] },
    { text: "Biscuit is Ana’s beagle", ago: 2 * HOUR, about: [k.biscuit] },
    { text: "Casa Lume is the restaurant Ana loves", ago: 3 * HOUR, about: [k.casa] },
    { text: "I work at Lumen Works", ago: 4 * HOUR, about: [k.lumen] },
    { text: "The Porto trip with Ana is in November", ago: 5 * HOUR, about: [k.trip] },
    { text: "I am leading Atlas this year", ago: 6 * HOUR, about: [k.atlas] },
    { text: "I am deciding whether to move to Lisbon", ago: 7 * HOUR, about: [k.lisbon] },
    { text: "I am reading Dune", ago: 8 * HOUR, about: [k.dune] },
    { text: "I started pottery this spring", ago: 9 * HOUR, about: [k.pottery] },
    { text: "I want to understand compound interest", ago: 10 * HOUR, about: [k.interest] },
    { text: "I was born on 12 March 1992 and live in Porto", ago: 11 * HOUR },
  ];
}

/** The pages of the `kinds` world: one article for each kind of info box, and yours. */
export function kindsPages(): PretendPage[] {
  const k = KIND_SUBJECTS;
  return [
    {
      subject: "you",
      article: kindArticle(
        "",
        ["[fact birthday]: <1992-03-12>", "[fact based_in]: <Porto>", "[fact diet]: <Vegetarian; no fish>", "[fact allergy]: <peanuts>"],
        "You live in Porto.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.ana,
      article: kindArticle(
        "Ana Souza",
        ["[fact subject_connection]: <Your oldest friend>", "[fact birthday]: <1988-07-02>", "[fact based_in]: <Porto>", "[fact role]: <Product designer>"],
        "Ana is your oldest friend.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.biscuit,
      article: kindArticle(
        "Biscuit",
        ["[fact subject_connection]: <Ana’s dog>", "[fact species]: <Dog>", "[fact breed]: <Beagle>", "[fact birthday]: <2020-06-01>"],
        "Biscuit is Ana’s beagle.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.casa,
      article: kindArticle(
        "Casa Lume",
        ["[fact subject_connection]: <Ana’s favourite>", "[fact type]: <restaurant>", "[fact location]: <Porto>", "[fact address]: <12 Rua das Flores>"],
        "Casa Lume is a restaurant in Porto.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.lumen,
      article: kindArticle(
        "Lumen Works",
        ["[fact subject_connection]: <Where you work>", "[fact type]: <employer>", "[fact based_in]: <Porto>", "[fact since]: <2021-03>"],
        "You work at Lumen Works.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.trip,
      article: kindArticle(
        "Porto trip",
        ["[fact subject_connection]: <A trip with Ana>", "[fact date]: <2026-11-20>", "[fact location]: <Porto>", "[fact status]: <planned>"],
        "The Porto trip is in November.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.atlas,
      article: kindArticle(
        "Atlas",
        ["[fact subject_connection]: <Your project at work>", "[fact status]: <active>", "[fact started]: <2026-01>", "[fact due]: <2026-12-15>"],
        "You are leading Atlas.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.lisbon,
      article: kindArticle(
        "Moving to Lisbon",
        ["[fact subject_connection]: <A choice you are weighing>", "[fact status]: <open>", "[fact why]: <A change of pace>"],
        "You are deciding whether to move.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.dune,
      article: kindArticle(
        "Dune",
        [
          "[fact subject_connection]: <A book you are reading>",
          "[fact form]: <book>",
          "[fact creator]: <Frank Herbert>",
          "[fact released]: <1965>",
          "[fact status]: <reading>",
        ],
        "You are reading Dune.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.pottery,
      article: kindArticle(
        "Pottery",
        ["[fact subject_connection]: <Something you took up>", "[fact since]: <2026-04>", "[fact level]: <Beginner>"],
        "You started pottery this spring.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
    {
      subject: k.interest,
      article: kindArticle(
        "Compound interest",
        ["[fact subject_connection]: <Something you want to understand>", "[fact level]: <Curious>"],
        "You want to understand compound interest.{c}",
      ),
      by: "sylo",
      ago: 1 * DAY,
    },
  ];
}

/** Ana Souza's article, citing her notes by their ids and one message of yours. */
export function anaArticle(notes: PretendNotes): string {
  const [casa, designer, porto, veg, birthday] = notes.about("Ana Souza");
  return [
    `[fact role]: <Product designer [^n${designer}]>`,
    `[fact based_in]: <Porto [^n${porto}]> {2024-08..}`,
    `[fact diet]: <Vegetarian [^n${veg}]>`,
    `[fact birthday]: <12 May [^n${birthday}]>`,
    `[fact workplace]: <[[org/lumen-works|Lumen Works]] [^n${designer}]>`,
    "",
    `**Ana Souza** is a product designer at [[org/lumen-works|Lumen Works]].[^n${designer}] She lives in Porto with her dog [[pet/biscuit|Biscuit]].[^n${porto}]`,
    "",
    "## Food",
    "",
    `She is vegetarian,[^n${veg}] and likes the back room at [[place/casa-lume|Casa Lume]].[^n${casa}]`,
    "",
    "## Birthdays",
    "",
    `Her birthday is on 12 May.[^n${birthday}] You meant to book a dinner for it.[^t3]`,
  ].join("\n");
}

/** The hospital's article: a lead and a row from its notes, and an About your Sylo read from the web, each sentence citing a page it read. */
export function hospitalArticle(notes: PretendNotes): string {
  const [checkups, parking] = notes.about("SickKids Hospital");
  return [
    `[fact parking]: <Elizabeth Street [^n${parking}]>`,
    '[web w1]: <https://www.sickkids.ca/en/about/> "About SickKids | sickkids.ca | 2026-10-14"',
    '[web w2]: <https://en.wikipedia.org/wiki/The_Hospital_for_Sick_Children> "The Hospital for Sick Children | en.wikipedia.org | 2026-10-14"',
    "",
    `SickKids Hospital is where the kids have their check-ups.[^n${checkups}]`,
    "",
    "## About",
    "",
    "SickKids is a paediatric hospital in Toronto, Ontario.[^w1] It was founded in 1875.[^w2] It is one of the largest children’s hospitals in the world.[^w2]",
  ].join("\n");
}

/**
 * The pages your Sylo writes, over a pretend session: the notes above, Ana's page written, and the live pages (../pages/live) met with the
 * pages the notes make (../pages/articles) exactly as a signed-in build's are, so reading, editing and removing go through the real code.
 */
export function standInWritten(world: WrittenDevWorld): MepediaSource {
  // `dates`: every moment is the page's own clock (`?at=`), so the notes' ages and the sources' days read as they would on that day
  const now = world === "dates" ? clockNow : () => Date.now();
  const sylo = new PretendSylo({
    now,
    after: 250,
    minor: SOURCES_MINOR,
    notes:
      world === "kinds"
        ? kindsNotes()
        : world === "dates"
          ? datesNotes()
          : world === "facts"
            ? factsNotes()
            : world === "owner"
              ? ownerNotes()
              : world === "quotes"
                ? quotesNotes()
                : world === "saved"
                  ? savedNotes()
                  : world === "imported"
                    ? importedNotes()
                    : writtenNotes(),
  });
  // the conversation this pretend Sylo holds is three messages long: a citation of the third is one of yours
  sylo.latestSeq = 3;
  const kept = new PretendPages(sylo, {
    now,
    after: world === "changed" ? 400 : 250,
    pages:
      world === "kinds"
        ? kindsPages()
        : world === "dates"
          ? datesPages()
          : world === "facts"
            ? factsPages()
            : world === "owner"
              ? ownerPages()
              : world === "imported"
                ? importedPages()
                : world === "quotes" || world === "saved"
                  ? []
                  : [
                      { subject: ANA_SOUZA, article: anaArticle, by: "you", ago: 2 * DAY, pins: 2, conflicts: 1, importance: 70 },
                      { subject: SICKKIDS, article: hospitalArticle, by: "sylo", ago: 5 * DAY },
                    ],
  });
  if (world === "refuses") {
    // every save turned down for its last citation of a note, as one your Sylo doesn't keep
    kept.refuse = (frame) => {
      if (frame.type !== "page_edit") return undefined;
      const last =
        citationsIn(frame.article)
          .filter((ref) => ref.startsWith("n"))
          .at(-1) ?? "n99";
      return { code: "citation_unknown", ref: last };
    };
  }
  if (world === "changed") {
    let once = false;
    kept.beforeOp = (frame) => {
      if (once || frame.type !== "page_edit" || !("page" in frame) || frame.page === undefined) return;
      once = true;
      kept.elsewhereWrites(frame.page, `${kept.pages.find((page) => page.page === frame.page)?.article ?? ""}\n\nShe ran the Porto half marathon in October.`);
    };
  }
  const chat = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const socket = sylo.socket();
      setTimeout(() => socket.open(), 30);
      return socket;
    },
  });
  const noted = new LiveNoted({ newId, handOver });
  noted.link(chat);
  const keeping = new LiveKeeping({ newId });
  keeping.link(chat);
  const articles = new LivePages({ newId });
  articles.link(chat);
  const written = new ArticlePages(articles, { idOf: pageId, readAhead: DRAWN });
  chat.start();
  if (world === "removed") {
    setTimeout(() => {
      const ana = kept.pageOf(ANA_SOUZA);
      if (ana !== undefined) kept.elsewhereRemoves(ana.page);
    }, 4000);
  }
  (globalThis as { __syloPagesDev?: unknown }).__syloPagesDev = { sylo, kept, live: articles, written, asked: () => kept.asked };
  // `dates`: the sources a signed-in list holds, and what the date scan (tools/mepedia-date-scan) walks: the days written down, the pages
  if (world === "dates") {
    const pages = new NotedPages(noted, { articles: written });
    (globalThis as { __syloDatesScan?: unknown }).__syloDatesScan = {
      fixtures: DATE_FIXTURES,
      pages: () => pages.getState().pages.map((page) => ({ id: page.id, name: page.name })),
      sources: DatesSources.ids(),
    };
    return { noted, hasPages: false, pages, brings: noted, keeping, articles, sources: new DatesSources(now()) };
  }
  if (world === "facts" || world === "quotes" || world === "saved" || world === "imported") {
    // `quotes`: the sources a signed-in list holds for messages a turn kept facts from with no quote, and a chat that answers for each message
    if (world === "quotes") pretendQuotesChat(now);
    return {
      noted,
      hasPages: false,
      pages: new NotedPages(noted, { articles: written }),
      brings: noted,
      keeping,
      articles,
      sources: new DatesSources(
        now(),
        world === "quotes" ? quotesListed(now()) : world === "saved" ? savedListed(now()) : world === "imported" ? importedListed(now()) : factsListed(now()),
      ),
    };
  }
  return { noted, hasPages: false, pages: new NotedPages(noted, { articles: written }), brings: noted, keeping, articles };
}
