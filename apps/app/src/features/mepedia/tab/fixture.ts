/**
 * Made-up Mepedia data for the tab's dev worlds (`?world=tab` and `?world=tab-scale`, in the sample-data build only), its tests and its scale
 * run. Made up end to end: nothing here is anyone's pod. Two sizes:
 *
 *   demoFixture()    a believable person's Mepedia: 58 pages, about 700 facts over ten months, a busy week (an import landed on Tuesday)
 *   scaleFixture()   5,000 facts on 1,500 pages over fourteen months: the size the tab has to stay fast at
 *
 * Each fact belongs to one page. A page is written when it has an article; a page with none yet has only a name and its facts, and what was
 * learned since the nightly update is waiting for the next one (tonight). Deterministic: the same seed always gives the same Mepedia.
 */

import { t } from "@lingui/core/macro";
import { dayWords, stamp } from "../../things/time";
import type { PageEntry } from "../pages/source";
import { type Kind, YOU } from "../types";
import type { TabData, TabSourceRow } from "./data";
import { type FactState, factsOf, type TabFact } from "./pipeline";

export type FixtureSource = { id: string; emoji: string; title: string; kind: string; at: number };

/** A page as the generator builds it: the page, and whether it has been written and which facts wait for its next write. */
type Built = PageEntry & { written: boolean; waiting: string[]; writtenAt?: number };

export type Fixture = {
  now: number;
  name: string;
  pages: PageEntry[];
  facts: TabFact[];
  sources: FixtureSource[];
  /** Pages with no article yet. */
  unwritten: Set<string>;
};

const DAY = 86_400_000;
const HOUR = 3_600_000;

function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = [
  "Nora",
  "Theo",
  "Lena",
  "Ravi",
  "Iris",
  "Kofi",
  "Sofia",
  "Elio",
  "June",
  "Pablo",
  "Mina",
  "Otis",
  "Wren",
  "Dara",
  "Hugo",
  "Yara",
  "Felix",
  "Ines",
  "Jonas",
  "Tess",
  "Ari",
  "Lucía",
  "Noor",
  "Basil",
  "Cleo",
  "Dev",
  "Esme",
  "Finn",
  "Greta",
  "Idris",
];
const LAST = [
  "Vale",
  "Park",
  "Ortiz",
  "Menon",
  "Hale",
  "Mensah",
  "Brandt",
  "Marchetti",
  "Okafor",
  "Reyes",
  "Lindqvist",
  "Abara",
  "Castell",
  "Dunmore",
  "Ferro",
  "Haddad",
  "Ivanov",
  "Jarvis",
  "Kaplan",
  "Moreau",
];
const MORE_FIRST = [
  "Amara",
  "Bruno",
  "Camille",
  "Dmitri",
  "Elena",
  "Farid",
  "Gia",
  "Hana",
  "Ilya",
  "Jamal",
  "Keiko",
  "Leo",
  "Mateo",
  "Nadia",
  "Omar",
  "Priya",
  "Quinn",
  "Rosa",
  "Soren",
  "Talia",
  "Umar",
  "Vera",
  "Wes",
  "Xena",
  "Yusuf",
  "Zoe",
  "Anika",
  "Bao",
  "Cyrus",
  "Delia",
  "Emil",
  "Fatima",
  "Gael",
  "Hiro",
  "Isla",
  "Joaquin",
  "Kira",
  "Luca",
  "Maeve",
  "Nico",
];
const MORE_LAST = [
  "Alder",
  "Bishop",
  "Cruz",
  "Doyle",
  "Eze",
  "Fontaine",
  "Gupta",
  "Holm",
  "Ito",
  "Jensen",
  "Khan",
  "Lund",
  "Mbeki",
  "Novak",
  "Osei",
  "Pruitt",
  "Quist",
  "Rahman",
  "Sato",
  "Tran",
  "Ueda",
  "Varga",
  "Weiss",
  "Yilmaz",
  "Zhou",
  "Arden",
  "Bellamy",
  "Costa",
  "Delgado",
  "Ekström",
  "Fisk",
  "Grayson",
  "Huang",
  "Ibarra",
  "Joshi",
  "Kovac",
  "Lemaire",
  "Moss",
  "Nakamura",
  "Ocampo",
];
const PLACE_WORDS = [
  "Maple",
  "Cedar",
  "Harbor",
  "Juniper",
  "Willow",
  "Copper",
  "Birch",
  "Summit",
  "Meadow",
  "Lantern",
  "Orchard",
  "Saffron",
  "Granite",
  "Marigold",
  "Sunset",
  "Larkspur",
  "Pebble",
  "Indigo",
  "Hazel",
  "Foxglove",
  "Brook",
  "Cobble",
  "Driftwood",
  "Ember",
];
const PLACE_NOUNS = [
  "Cafe",
  "Bakery",
  "Studio",
  "Market",
  "Clinic",
  "Gym",
  "Library",
  "Cinema",
  "Hostel",
  "Garden",
  "Diner",
  "Books",
  "Pottery",
  "Hardware",
  "Bistro",
  "Cellars",
  "Dental",
  "Yoga",
  "Records",
  "Laundry",
];
const PLACES = [
  "Lisbon",
  "Kyoto",
  "Pine Ridge Cabin",
  "Harbor Street Cafe",
  "Denver",
  "Alder Park",
  "Mill Road Climbing Gym",
  "Casa Lume",
  "Granville Market",
  "Lake Aster",
  "Oslo",
  "Porto",
  "Maple Dental",
  "The Corner Bakery",
  "Redwood Trailhead",
  "Nobu Dumplings",
  "Fairmount Library",
  "Skyline Hostel",
];
const PLANS = [
  "Lisbon trip",
  "Mom's 60th dinner",
  "Kitchen renovation",
  "Marathon training",
  "Move to Denver",
  "Wedding weekend",
  "Passport renewal",
  "Car search",
  "Piano recital",
  "Tax filing",
  "Book club",
  "Camping in September",
];
const WORK = ["Lumen Works", "Q4 planning", "Onboarding redesign", "Offsite", "Hiring loop", "Acme Labs", "Pricing review", "Launch checklist", "Design crit"];
const INTERESTS = ["Bouldering", "Sourdough", "Film photography", "Jazz piano", "Indie games", "Urban gardening", "Chess"];

const SOURCES: Omit<FixtureSource, "at">[] = [
  { id: "s-chat", emoji: "💬", title: "Main chat", kind: "Message" },
  { id: "s-lisbon", emoji: "💬", title: "Side chat · Lisbon trip", kind: "Message" },
  { id: "s-cal", emoji: "📅", title: "Calendar", kind: "Calendar" },
  { id: "s-mail", emoji: "✉️", title: "Email", kind: "Email" },
  { id: "s-import", emoji: "📥", title: "Your ChatGPT memories", kind: "Import" },
  { id: "s-notes", emoji: "📝", title: "Notes app", kind: "Notes" },
  { id: "s-photos", emoji: "🖼️", title: "Photos", kind: "Photos" },
  { id: "s-call", emoji: "📞", title: "Phone calls", kind: "Call" },
  { id: "s-maps", emoji: "📍", title: "Places you went", kind: "Location" },
];

const FACT_BITS: Record<string, string[]> = {
  person: [
    "prefers texts to calls",
    "has a birthday on {d}",
    "is allergic to shellfish",
    "moved to {p} last spring",
    "plays {i} on weekends",
    "is your {rel}",
    "gets coffee with you most Fridays",
    "is learning {i}",
  ],
  place: [
    "is a ten minute walk from home",
    "closes at 6 PM on Sundays",
    "has the best {i} in town",
    "is where you first met {n}",
    "needs a reservation on weekends",
    "you went to again on {d}",
  ],
  plan: [
    "is booked for {d}",
    "still needs a decision on {i}",
    "has a budget of about {m}",
    "depends on {n} confirming",
    "was moved to {d}",
    "is on your calendar for {d}",
  ],
  work: [
    "has a review on {d}",
    "is owned by {n}",
    "slipped a week because of {i}",
    "needs your sign-off",
    "is the main thing this quarter",
    "was discussed with {n}",
  ],
  interest: ["is something you do on {d} mornings", "you started again in {d}", "you would like to try with {n}", "is better with {i}"],
};
const RELS = ["sister", "old roommate", "manager", "neighbor", "cousin", "climbing partner", "dentist", "friend from college"];

function pick<T>(r: () => number, list: readonly T[]): T {
  return list[Math.floor(r() * list.length)] as T;
}

function bit(r: () => number, kind: string, names: readonly string[]): string {
  const key =
    kind === "person" || kind === "pet"
      ? "person"
      : kind === "place"
        ? "place"
        : kind === "event" || kind === "project" || kind === "decision"
          ? "plan"
          : kind === "work" || kind === "org"
            ? "work"
            : "interest";
  const t = pick(r, FACT_BITS[key] ?? FACT_BITS.interest);
  const days = ["Monday", "Tuesday", "Thursday", "Saturday", "Oct 31", "Nov 14", "March 3", "the 12th"];
  return t
    .replace("{d}", pick(r, days))
    .replace("{p}", pick(r, PLACES))
    .replace("{i}", pick(r, INTERESTS).toLowerCase())
    .replace("{n}", pick(r, names))
    .replace("{rel}", pick(r, RELS))
    .replace("{m}", `$${(1 + Math.floor(r() * 18)) * 250}`);
}

type Spec = { kind: Kind; name: string };

/** A hub-and-clusters Mepedia: `n` pages, a spine of important ones, links mostly within a cluster. */
function pagesOf(n: number, r: () => number, start: number, now: number): Built[] {
  const specs: Spec[] = [];
  const used = new Set<string>();
  const add = (kind: Kind, name: string) => {
    if (used.has(name.toLowerCase())) return;
    used.add(name.toLowerCase());
    specs.push({ kind, name });
  };
  for (const p of PLACES) add("place", p);
  for (const p of PLANS) add(/trip|dinner|weekend|camping|recital/i.test(p) ? "event" : "project", p);
  for (const p of WORK) add(p.includes(" ") && !/Labs|Works/.test(p) ? "work" : "org", p);
  for (const p of INTERESTS) add("interest", p);
  add("concept", "Your Sylo");
  add("concept", "Your pod");
  // names are made of a first and a last name, a place of a word and a noun: never a number on the end
  const firsts = [...FIRST, ...MORE_FIRST];
  const lasts = [...LAST, ...MORE_LAST];
  let i = 0;
  while (specs.length < n && i < 40_000) {
    // every first name meets every last name before any pair repeats (37 and 60 share no factor)
    const f = firsts[i % firsts.length] as string;
    const l = lasts[(3 * (i % firsts.length) + Math.floor(i / firsts.length) * 37) % lasts.length] as string;
    add(i % 11 === 10 ? "pet" : "person", `${f} ${l}`);
    if (specs.length >= n) break;
    if (i % 5 === 4) add(pick(r, ["place", "event", "interest", "work", "org"] as const), `${pick(r, PLACE_WORDS)} ${pick(r, PLACE_NOUNS)}`);
    i++;
  }
  const kinds = specs.slice(0, n - 1);
  const pages: Built[] = [];
  const born = (k: number) => start + Math.floor((k / Math.max(1, n)) * (now - start - 2 * DAY));
  pages.push(page(YOU, "You", "person", start, now, 100, 1, 1, true));
  kinds.forEach((s, k) => {
    const importance = k < 12 ? 70 + Math.floor(r() * 30) : Math.floor(Math.pow(r(), 1.6) * 80);
    const ring = (importance > 66 ? 1 : importance > 33 ? 2 : 3) as 1 | 2 | 3;
    // the pages that came first have been written; the newest ones are still waiting
    const written = born(k) < now - 2 * DAY && (k < n * 0.93 || r() < 0.3);
    pages.push(page(`p${k}`, s.name, s.kind, born(k), now, importance, ring, 0.3 + 0.7 * (importance / 100), written));
  });
  // connections: a spine to you, then each page to a few earlier ones (mostly near it in birth order, a few far)
  const links = pages.map(() => new Set<string>());
  const link = (a: number, b: number) => {
    if (a === b) return;
    links[a]?.add(pages[b]!.id);
    links[b]?.add(pages[a]!.id);
  };
  for (let k = 1; k < pages.length; k++) {
    const hub = pages[k]!.importance! > 60 || r() < 0.06;
    if (hub) link(0, k);
    const near = Math.max(1, k - 1 - Math.floor(r() * Math.min(40, k)));
    link(k, near);
    if (r() < 0.55) link(k, 1 + Math.floor(r() * Math.max(1, k - 1)));
    if (r() < 0.2) link(k, 1 + Math.floor(r() * Math.min(14, k)));
  }
  return pages.map((p, k) => ({ ...p, links: [...(links[k] as Set<string>)].map((to) => ({ to })) }));
}

function page(
  id: string,
  name: string,
  kind: Kind,
  createdAt: number,
  now: number,
  importance: number,
  ring: 1 | 2 | 3,
  relevance: number,
  written: boolean,
): Built {
  return {
    id,
    kind,
    name,
    ring,
    lines: [],
    links: [],
    at: Math.min(now, createdAt + DAY),
    second: "",
    preview: "",
    importance,
    relevance,
    createdAt,
    written,
    waiting: [],
  };
}

/** The wording under a page's name: its kind, and what it is to you where a page has said. */
function secondOf(p: Built, facts: number): string {
  const kind = {
    person: "Person",
    pet: "Pet",
    org: "Organization",
    project: "Project",
    place: "Place",
    event: "Event",
    decision: "Decision",
    concept: "Concept",
    work: "Work",
    interest: "Interest",
  }[p.kind];
  return `${kind} · ${facts} ${facts === 1 ? "fact" : "facts"}`;
}

export type FixtureOptions = { pages: number; facts: number; seed: number; months: number; busyWeek: number };

export function makeFixture({ pages: np, facts: nf, seed, months, busyWeek }: FixtureOptions): Fixture {
  const r = rng(seed);
  // a fixed clock: Friday 30 Oct 2026, 3:10 PM (device time), so the weeks and months read the same every run
  const now = new Date(2026, 9, 30, 15, 10).getTime();
  const start = new Date(now - months * 30.4 * DAY).getTime();
  const ps = pagesOf(np, r, start, now);
  const names = ps.filter((p) => p.kind === "person").map((p) => p.name);
  const weight = ps.map((p, k) => (k === 0 ? 0 : 1 + Math.pow(p.importance ?? 1, 1.8) / 90));
  const total = weight.reduce((a, b) => a + b, 0);
  const cum: number[] = [];
  weight.reduce((a, b, k) => ((cum[k] = a + b), a + b), 0);
  const pageAt = () => {
    const x = r() * total;
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((cum[mid] as number) < x) lo = mid + 1;
      else hi = mid;
    }
    return ps[Math.max(1, lo)] as Built;
  };
  const sources: FixtureSource[] = SOURCES.map((s, i) => ({ ...s, at: now - Math.floor(r() * 9 * DAY) - i * HOUR }));
  const weekStart = (() => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  })();
  // the nightly update ran at 04:00 today: what was learned since is waiting for the next one (tonight)
  const lastUpdate = (() => {
    const d = new Date(now);
    d.setHours(4, 0, 0, 0);
    return d.getTime();
  })();
  const facts: TabFact[] = [];
  const make = (at: number, sourceId: string) => {
    const p = pageAt();
    const born = p.createdAt ?? start;
    const t = Math.max(at, born);
    const k = facts.length;
    const state: FactState = Math.min(t, now) > lastUpdate || !p.written ? "waiting" : r() < 0.04 ? "kept" : "onPage";
    facts.push({
      key: `f${k}`,
      lineId: `l${k}`,
      text: `${p.kind === "person" || p.kind === "pet" ? p.name.split(" ")[0] : p.name} ${bit(r, p.kind, names)}`,
      at: Math.min(t, now - 1000 * Math.floor(r() * 60)),
      sensitive: false,
      page: p,
      sourceId,
      state,
    });
    if (state === "waiting") p.waiting.push(`f${k}`);
  };
  const importedN = Math.round(nf * 0.04);
  const body = nf - busyWeek - importedN;
  for (let k = 0; k < body; k++) {
    // steady learning with a slow ramp and a few busy days: the ramp makes the history a shape, not a wall
    const u = Math.pow(r(), 0.8);
    const day = Math.floor(u * (now - start - DAY));
    const jitter = Math.floor(r() * 14 * HOUR) + 7 * HOUR;
    const at = start + day - (day % DAY) + jitter;
    make(Math.min(at, weekStart - 1), pick(r, ["s-chat", "s-chat", "s-cal", "s-mail", "s-notes", "s-call", "s-maps", "s-photos", "s-lisbon"]));
  }
  // the busy week, Monday to now (Friday 3 PM): chat most days, an import on Tuesday evening, today up to now
  const DAYS = [0.13, 0.3, 0.17, 0.22, 0.18];
  for (let k = 0; k < busyWeek; k++) {
    let u = r();
    let day = 0;
    while (day < DAYS.length - 1 && u > (DAYS[day] as number)) u -= DAYS[day++] as number;
    const today = day === 4;
    const d = new Date(weekStart + day * DAY);
    const hour = today ? 7 + r() * 8 : day === 1 && r() < 0.5 ? 18 + r() * 3 : 7 + r() * 15;
    d.setHours(Math.floor(hour), Math.floor((hour % 1) * 60), 0, 0);
    const imported = day === 1 && hour > 17 && r() < 0.85;
    make(Math.min(d.getTime(), now - 60_000), imported ? "s-import" : pick(r, ["s-chat", "s-chat", "s-cal", "s-mail", "s-lisbon"]));
  }
  // an import landed ten months ago too: a tall bar in the Year view
  const importAt = start + 30 * DAY;
  for (let k = 0; k < importedN; k++) make(importAt + Math.floor(r() * 6 * HOUR), "s-import");
  facts.sort((a, b) => a.at - b.at);
  const count = new Map<string, number>();
  for (const f of facts) count.set(f.page!.id, (count.get(f.page!.id) ?? 0) + 1);
  for (const p of ps) {
    p.second = secondOf(p, count.get(p.id) ?? 0);
    p.preview = p.written ? `${p.name}: what your Sylo has gathered, in short.` : "";
    if (p.written) p.writtenAt = Math.max(p.createdAt ?? start, lastUpdate - Math.floor(r() * 2 * DAY));
  }
  return { now, name: "Pip", pages: ps, facts, sources, unwritten: new Set(ps.filter((p) => !p.written).map((p) => p.id)) };
}

export const demoFixture = (): Fixture => makeFixture({ pages: 58, facts: 700, seed: 11, months: 10, busyWeek: 143 });
export const scaleFixture = (): Fixture => makeFixture({ pages: 1500, facts: 5000, seed: 29, months: 14, busyWeek: 260 });

/** The fixture as the tab reads it, with the update job held at a phase where a still wants one (`?job=`). */
export function tabDataOf(fx: Fixture, job: TabData["job"] = null): TabData {
  const by = new Map(fx.sources.map((s) => [s.id, s]));
  return {
    name: fx.name,
    now: fx.now,
    pages: fx.pages,
    facts: fx.facts,
    unwritten: fx.unwritten,
    job,
    hasSources: true,
    updatePage: () => undefined,
    sourceTitle: (id) => by.get(id)?.title,
    sourceRow: (id, facts, last): TabSourceRow | undefined => {
      const s = by.get(id);
      if (s === undefined) return undefined;
      const when = t`${{ day: dayWords(last, fx.now) }}, ${{ time: stamp(last) }}`;
      return {
        id,
        emoji: s.emoji,
        title: s.title,
        pieces: [s.kind, when, factsOf(facts)],
        label: t`${{ title: s.title }}. ${{ kind: s.kind }}, ${{ facts: factsOf(facts) }}`,
      };
    },
  };
}

/** The update job at each of its phases, as the import view and Tasks word them (made-up counts). */
export const DEMO_JOBS = {
  reading: { phase: "reading", detail: "Read 14 of 22 parts · 387 facts found so far", progress: 14 / 22 },
  planning: { phase: "planning", detail: "Choosing pages for 619 facts", progress: 0.5 },
  writing: { phase: "writing", detail: "Writing 20 pages · 7 of 20 done", progress: 7 / 20 },
  done: { phase: "done", detail: "Updated 20 pages from 619 facts", progress: 1 },
} as const satisfies Record<string, NonNullable<TabData["job"]>>;
