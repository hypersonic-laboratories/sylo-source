/**
 * The made-up notes the growing graph and the growth screen's long timeline are drawn from (the dev worlds `grow-<n>` and `history`): pages in
 * clusters with a hub each, born in order over a span of days. Kept apart from ./dev-worlds so the notes' own dev states can reach them without
 * reaching the sample pages (the picker is the only way to those).
 */
import type { Kind } from "../types";
import type { About, AboutNote } from "./derive";

const DAY = 86_400_000;

const GROW_FIRST = ["Ana", "Bea", "Caio", "Dora", "Edu", "Filipa", "Gil", "Helena", "Ivo", "Joana", "Kiko", "Lia", "Mateus", "Nuno", "Olívia", "Paulo"];
const GROW_SECOND = [
  "Alder",
  "Brook",
  "Cedar",
  "Dune",
  "Ember",
  "Fern",
  "Grove",
  "Harbor",
  "Iris",
  "Juniper",
  "Kestrel",
  "Lantern",
  "Meadow",
  "Nettle",
  "Orchard",
  "Pine",
  "Quarry",
  "Ridge",
  "Sage",
  "Thistle",
  "Umber",
  "Vale",
  "Willow",
  "Yarrow",
  "Zephyr",
  "Birch",
  "Cove",
  "Dell",
  "Elm",
  "Fjord",
];
const GROW_KINDS: readonly Kind[] = ["person", "place", "project", "org", "interest", "event", "pet", "work", "decision", "concept"];

/** A cheap, repeatable stream of 0..1 numbers from an index: the same world every time. */
function unit(i: number, salt: number): number {
  let h = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(salt + 7, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** Made-up, harmless lines for a made-up page: one of a few for its kind, naming it, picked by the index (so a list reads like a real one). */
const GROW_LINES: Readonly<Record<Kind, readonly string[]>> = {
  person: [
    "{n} is easiest to reach with a voice note",
    "{n} asked to move the catch-up to Thursday",
    "{n} does not eat walnuts",
    "{n} sends a postcard from every trip",
    "{n} is learning to bake sourdough",
  ],
  place: ["The best table at {n} is by the window", "{n} gets crowded after six", "A short walk from {n} there is a good bakery", "{n} is closed on Mondays"],
  project: [
    "{n} needs a first draft by the end of the month",
    "{n} is waiting on two answers",
    "The next step for {n} is a short outline",
    "{n} moved to the autumn",
  ],
  org: ["{n} answers email faster than calls", "{n} closes early on Fridays", "The contact at {n} changed in the spring"],
  interest: ["{n} takes up most Sunday mornings", "A new book about {n} is on the list", "{n} is better with company"],
  event: ["{n} is on the second weekend of the month", "Bring a folding chair to {n}", "{n} starts later than the invitation says"],
  pet: ["{n} gets the small treats before bed", "{n} is due at the vet in spring", "{n} will not eat from the blue bowl"],
  work: ["{n} was handed over with a short note", "{n} has a review on Friday", "{n} is mostly done, a few edits left"],
  decision: ["Kept {n} for another quarter", "{n} was settled after a long talk", "{n} is worth looking at again in June"],
  concept: ["{n} came up again in a long conversation", "{n} is easier to explain with an example", "{n} keeps coming back"],
};
const GROW_PAIR = ["{a} and {b} came up together", "{a} mentioned {b} twice this week", "{b} is the reason {a} changed plans", "{a} and {b} met at a dinner"];
const fill = (line: string, vars: Readonly<Record<string, string>>) => line.replace(/\{(\w)\}/g, (_, k: string) => vars[k] ?? "");

/**
 * The notes of a world of `count` pages for the growing graph: pages in clusters of a dozen with a hub each, born in order over `spanDays` (300)
 * (the first notes are the oldest), every page's first note naming its hub, a second naming a cluster mate, and now and then one naming a
 * page in another cluster. The importance is spread so the discs differ. Nothing in a note is sensitive.
 */
export function growNotes(count: number, now: number, spanDays = 300): AboutNote[] {
  const per = 12;
  const span = spanDays * DAY;
  const subject = (i: number): About => ({
    kind: GROW_KINDS[(i * 7 + Math.floor(i / per)) % GROW_KINDS.length],
    name: `${GROW_FIRST[i % GROW_FIRST.length]} ${GROW_SECOND[Math.floor(i / GROW_FIRST.length) % GROW_SECOND.length]}${i >= GROW_FIRST.length * GROW_SECOND.length ? ` ${Math.floor(i / (GROW_FIRST.length * GROW_SECOND.length)) + 1}` : ""}`,
  });
  const notes: AboutNote[] = [];
  for (let i = 0; i < count; i++) {
    const cluster = Math.floor(i / per);
    const hub = cluster * per;
    const born = now - span + Math.floor((i / Math.max(1, count)) * span);
    const importance = i === hub ? 70 + Math.floor(unit(i, 1) * 30) : Math.floor(unit(i, 2) * 85);
    const about: About[] = [subject(i)];
    if (i !== hub) about.push(subject(hub));
    else if (cluster > 0) about.push(subject(Math.floor(unit(i, 3) * cluster) * per));
    const lead = about[0];
    const lineOf = (salt: number) => {
      const set = GROW_LINES[lead.kind];
      return fill(set[Math.floor(unit(i, salt) * set.length)], { n: lead.name });
    };
    const pairOf = (salt: number, other: About) => fill(GROW_PAIR[Math.floor(unit(i, salt) * GROW_PAIR.length)], { a: lead.name, b: other.name });
    notes.push({ id: `g${i}-0`, text: lineOf(11), at: born, about, importance });
    if (i % per > 1) {
      const other = subject(hub + 1 + Math.floor(unit(i, 4) * ((i % per) - 1)));
      notes.push({ id: `g${i}-1`, text: pairOf(12, other), at: born + 2 * DAY, about: [subject(i), other], importance });
    }
    // a bridge to an older cluster's hub, now and then, so the clusters hang together without melting into one
    if (i % 19 === 0 && i > per) {
      const other = subject(Math.floor(unit(i, 5) * cluster) * per);
      notes.push({ id: `g${i}-2`, text: pairOf(13, other), at: born + 5 * DAY, about: [subject(i), other], importance });
    }
  }
  return notes;
}
