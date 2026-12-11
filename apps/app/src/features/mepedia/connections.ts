/**
 * What the panel and the article say about a page beyond its lines: who and what it's connected to
 * (grouped by kind, as the founder's panel lists them), and its open loops in Things. Pure: the same
 * pages and clock always read the same. (When anything last happened with a page is the page's own
 * `at`, which its source works out.)
 *
 *   connections(maya, pages, true)   // [{ group: People, pages: [{ page: sam, label: 'Her other parent' }, …] }, …]
 *   openLoops(maya, things, now)     // the passport renewal: Watching · next check 8 AM
 */
// relative, not "@/": pages/view.ts reads these under test too

import { t } from "@lingui/core/macro";
import { formatAddress, slugify } from "@sylo/mepedia/address";
import { derive } from "../things/derive";
import { nextShort } from "../things/time";
import type { Thing } from "../things/types";

import type { PageEntry } from "./pages/source";
import { type Relation, tieOf } from "./relationship";
import { type Kind, YOU } from "./types";

/** The panel's connection rows, in the founder's order: people first, then the rest of a life. */
export const CONNECTION_GROUPS: { id: string; label: string; kinds: Kind[] }[] = [
  {
    id: "people",
    get label() {
      return t`Related people`;
    },
    kinds: ["person"],
  },
  {
    id: "pets",
    get label() {
      return t`Pets`;
    },
    kinds: ["pet"],
  },
  {
    id: "orgs",
    get label() {
      return t`Organizations`;
    },
    kinds: ["org"],
  },
  {
    id: "work",
    get label() {
      return t`Work`;
    },
    kinds: ["work"],
  },
  {
    id: "projects",
    get label() {
      return t`Projects`;
    },
    kinds: ["project"],
  },
  {
    id: "places",
    get label() {
      return t`Places`;
    },
    kinds: ["place"],
  },
  {
    id: "plans",
    get label() {
      return t`Plans`;
    },
    kinds: ["event", "decision"],
  },
  {
    id: "interests",
    get label() {
      return t`Interests`;
    },
    kinds: ["interest", "concept"],
  },
];

/** A connected page, what it is to this one where the source says (`labels`, shown as it is) and the relation the source states for it, if any. */
export type Connection = { page: PageEntry; label?: string; relation?: Relation };
export type ConnectionGroup = { id: string; label: string; pages: Connection[] };

/**
 * Every page this one is connected to, either way (its own links, and pages that link to it), once
 * each, with what it is to this page: this page's own words for it when it has them ("Her other
 * parent"), else the other page's ("Has Maya's renewal" seen from Passport Canada). Grouped and in
 * CONNECTION_GROUPS' order; within a group, closest to your life first, then by name. Where the source
 * has no words for a connection (`labels` false), a connection is only that: no label, the other page's
 * role not borrowed for one.
 */
export function connections(page: PageEntry, pages: readonly PageEntry[], labels: boolean): ConnectionGroup[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const found = new Map<string, Connection>();
  const said = (label: string | undefined): { label?: string } => (labels && label !== undefined ? { label } : {});
  const stated = (relation: Relation | undefined): { relation?: Relation } => (relation === undefined ? {} : { relation });
  for (const l of page.links) {
    const other = byId.get(l.to);
    if (other && other.id !== page.id) found.set(other.id, { page: other, ...said(l.label), ...stated(l.relation) });
  }
  for (const other of pages) {
    if (other.id === page.id || found.has(other.id)) continue;
    const back = other.links.find((l) => l.to === page.id);
    if (back) found.set(other.id, { page: other, ...said(other.role), ...stated(page.id === YOU ? relationToYou(other) : undefined) });
  }
  const ring = (p: PageEntry) => (p.id === YOU ? 0 : p.ring);
  return CONNECTION_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    pages: [...found.values()]
      .filter((c) => g.kinds.includes(c.page.kind))
      .sort((a, b) => ring(a.page) - ring(b.page) || a.page.name.localeCompare(b.page.name)),
  })).filter((g) => g.pages.length > 0);
}

/** How pressing an open loop is: it waits on you, Sylo's on it, or Sylo's only watching. */
export type Risk = "you" | "on" | "watching";

export type Loop = { thing: Thing; risk: Risk; due: string };

/**
 * The page's open loops (its things in Things that aren't done), what each needs, and when it next
 * moves: your answer, Sylo's next step, or the next check. Done and stopped things aren't loops.
 */
export function openLoops(page: Pick<PageEntry, "things">, things: readonly Thing[], now: number): Loop[] {
  const out: Loop[] = [];
  for (const id of page.things ?? []) {
    const thing = things.find((x) => x.id === id);
    if (!thing || thing.state === "done" || thing.state === "stopped") continue;
    const d = derive(thing, now);
    const nextAt = d.nextAt ? nextShort(d.nextAt, now) : undefined;
    if (thing.state === "needs") out.push({ thing, risk: "you", due: thing.ask ?? t`Needs you` });
    else if (thing.state === "on") out.push({ thing, risk: "on", due: nextAt ? t`By ${nextAt}` : t`On it` });
    // a watch looks again; a chore (a reorder) simply comes round
    else out.push({ thing, risk: "watching", due: nextAt ? (thing.cadence ? t`Next check ${nextAt}` : t`Next ${nextAt}`) : t`Watching` });
  }
  // what waits on you first, then what's moving, then what's only watched
  const rank: Record<Risk, number> = { you: 0, on: 1, watching: 2 };
  return out.sort((a, b) => rank[a.risk] - rank[b.risk]);
}

// ───────────────────────────────────────────── a person's connections, by what each is to them

/**
 * How a page groups what it is connected to, in the order the mockup draws them. These words are the person's view: a pet is who they
 * live with, a company is where they work. A page that is not a person's keeps the people on it in one group named for its kind (PEOPLE_LABEL)
 * and words its other groups from its own side (OTHER_LABEL), so a company never reads "Works at: Ana".
 */
export const RELATION_GROUPS = [
  {
    id: "family",
    get label() {
      return t`Family`;
    },
  },
  {
    id: "lives-with",
    get label() {
      return t`Lives with`;
    },
  },
  {
    id: "people",
    get label() {
      return t`People`;
    },
  },
  {
    id: "works-at",
    get label() {
      return t`Works at`;
    },
  },
  {
    id: "place",
    get label() {
      return t`Connected place`;
    },
  },
  {
    id: "knows",
    get label() {
      return t`Knows`;
    },
  },
  {
    id: "takes-part",
    get label() {
      return t`Takes part in`;
    },
  },
  {
    id: "context",
    get label() {
      return t`Project context`;
    },
  },
  // a person only named beside this page: no relationship is said, so none is claimed
  {
    id: "mentioned",
    get label() {
      return t`Mentioned`;
    },
  },
] as const;
export type RelationGroupId = (typeof RELATION_GROUPS)[number]["id"];

/** What the people on a page that is not a person's are to it, in its own words; a pet's people are who it lives with. */
const PEOPLE_LABEL: Readonly<Partial<Record<Kind, string>>> = {
  get event() {
    return t`Attended by`;
  },
  get project() {
    return t`People involved`;
  },
};

/** The other groups of a page that is not a person's, said from that page's side instead of a person's. */
const OTHER_LABEL: Readonly<Partial<Record<RelationGroupId, string>>> = {
  get family() {
    return t`Related`;
  },
  get ["lives-with"]() {
    return t`Pets`;
  },
  get ["works-at"]() {
    return t`Related organizations`;
  },
  get knows() {
    return t`Related`;
  },
  get ["takes-part"]() {
    return t`Related plans`;
  },
};

const isPersonal = (page: PageEntry) => page.kind === "person" || page.id === YOU;

/** The label of group `id` on `page`: the mockup's words on a person's page, the page's own side on any other. */
export function relationLabel(page: PageEntry, id: RelationGroupId): string {
  const base = RELATION_GROUPS.find((group) => group.id === id)?.label ?? id;
  if (isPersonal(page)) return base;
  if (id === "people") return PEOPLE_LABEL[page.kind] ?? base;
  if (id === "lives-with" && page.kind === "pet") return base;
  return OTHER_LABEL[id] ?? base;
}

/** What a typed link row says (`[link works-at]`), seen from the page that holds it, as a group. `relates-to` says nothing and is left out. */
const LINK_GROUP: Readonly<Record<string, RelationGroupId>> = {
  knows: "knows",
  "parent-of": "family",
  "child-of": "family",
  "sibling-of": "family",
  "partner-of": "family",
  "works-at": "works-at",
  employs: "knows",
  "founder-of": "works-at",
  "located-in": "place",
  "location-of": "place",
  "participated-in": "takes-part",
  "has-participant": "takes-part",
};

/** What a page-valued box row says about the page it names, when the row's own page is the person's: the family, the work, the home. */
export const ROW_GROUP: Readonly<Record<string, { group: RelationGroupId; both: boolean }>> = {
  partner: { group: "family", both: true },
  workplace: { group: "works-at", both: false },
  based_in: { group: "place", both: false },
  location: { group: "place", both: false },
  with: { group: "takes-part", both: true },
};

const WIKILINK = /\[\[([^[\]|/\s]+)\/([^[\]|\s]+)(?:\|([^[\]]*))?\]\]/g;

/** The page ids this page's article names, each with the rows or link kinds that name it: what the article itself says each page is to it. */
function namedBy(
  page: PageEntry,
  byAddress: ReadonlyMap<string, string>,
  byName: ReadonlyMap<string, string> = new Map(),
): Map<string, { rows: string[]; links: string[] }> {
  const idOf = (address: string) => page.article?.targets.get(address) ?? byAddress.get(address);
  const out = new Map<string, { rows: string[]; links: string[] }>();
  const article = page.article;
  if (article === undefined) return out;
  const entry = (id: string) => {
    let found = out.get(id);
    if (found === undefined) out.set(id, (found = { rows: [], links: [] }));
    return found;
  };
  for (const row of article.derived.infobox) {
    for (const match of row.value.matchAll(WIKILINK)) {
      const id = idOf(`${match[1]}/${match[2]}`);
      if (id !== undefined) entry(id).rows.push(row.predicate);
    }
    // a row that names a page in plain words ("Works at: Mercy Hospital") says the same as one that links it
    if (ROW_GROUP[row.predicate] !== undefined && !row.value.includes("[[")) {
      for (const part of row.value.replace(/\[\^?[^\]]*\]/g, "").split(/,|;|\band\b/)) {
        const id = byName.get(part.trim().toLowerCase());
        if (id !== undefined && id !== page.id) entry(id).rows.push(row.predicate);
      }
    }
  }
  for (const link of article.derived.links) {
    if (link.origin !== "row") continue;
    const id = idOf(formatAddress(link.target));
    if (id !== undefined) entry(id).links.push(link.relation);
  }
  return out;
}

/** What a page is to you, as the source states it: its own `relation`, else the one its newest line carries. None where nothing states it. */
export function relationToYou(page: PageEntry): Relation | undefined {
  return page.relation ?? page.lines.find((line) => line.relation !== undefined)?.relation;
}

/**
 * What `other` is to you, as a relation the pages state, where one of the two pages is yours: on your page, what the other page is to you; on
 * another page, what that page is to you, which is the tie seen from its side. Nothing between two pages neither of which is yours unless a link
 * of the page states it.
 */
export function relationBetween(page: PageEntry, other: PageEntry, linked?: Relation): { readonly relation: Relation; readonly ofOther: boolean } | undefined {
  if (page.id === YOU) {
    const relation = relationToYou(other);
    return relation === undefined ? undefined : { relation, ofOther: true };
  }
  if (other.id === YOU) {
    const relation = relationToYou(page);
    return relation === undefined ? undefined : { relation, ofOther: false };
  }
  return linked === undefined ? undefined : { relation: linked, ofOther: true };
}

/**
 * Which group `other` is in, on the person's page `page`. The page's own typed fields come first (a typed link row, then a row of its box that
 * names the other page: `partner`, `workplace`, `based_in`), then what the other page says of itself (a row of its box that names this page), then a
 * relation the source states, and only then what kind of page it is. Nothing is read out of a label, a role or a note's words.
 */
export function relationGroup(
  page: PageEntry,
  other: PageEntry,
  said: ReadonlyMap<string, { rows: string[]; links: string[] }>,
  byAddress: ReadonlyMap<string, string>,
  relation?: Relation,
  byName: ReadonlyMap<string, string> = new Map(),
): RelationGroupId {
  // the people on a page that is not a person's are read by what they are to it, never by a person's words
  if (!isPersonal(page) && other.kind === "person") return page.kind === "pet" ? "lives-with" : "people";
  const mine = said.get(other.id);
  for (const relation of mine?.links ?? []) {
    const group = LINK_GROUP[relation];
    if (group !== undefined) return group;
  }
  for (const row of mine?.rows ?? []) {
    const group = ROW_GROUP[row]?.group;
    if (group !== undefined) return group;
  }
  const theirs = namedBy(other, byAddress, byName).get(page.id);
  for (const relation of theirs?.links ?? []) {
    const group = LINK_GROUP[relation];
    if (group !== undefined) return group;
  }
  for (const row of theirs?.rows ?? []) {
    const entry = ROW_GROUP[row];
    if (entry?.both) return entry.group;
  }
  // a relation the source states: on the link, on the page itself, or on the other end. Words are never read for one.
  const stated = relationBetween(page, other, relation)?.relation ?? relation;
  const tie = tieOf(stated);
  if (tie === "family" || tie === "lives-with") return tie;
  if (stated === "works-at" && other.kind === "org") return "works-at";
  if (other.kind === "person") return tie === "knows" ? "knows" : "mentioned";
  switch (other.kind) {
    case "pet":
      return "lives-with";
    case "place":
    case "org":
      return "place";
    case "event":
    case "project":
      return "takes-part";
    default:
      return "context";
  }
}

/**
 * The page's connections, grouped as the mockup groups them (Family, Lives with, Works at, Connected place, Knows, Takes part in,
 * Project context): a person's by what each is to them, any other page's by what each is to it. Every connection is in one group, once; empty groups are not listed.
 */
export function relatedGroups(page: PageEntry, pages: readonly PageEntry[], labels: boolean): ConnectionGroup[] {
  const kinds = connections(page, pages, labels);
  // an article's row names a page by its address, which is its kind and its name's slug: where the article's links don't say, the pages do
  const byAddress = new Map(pages.map((each) => [`${each.kind}/${slugify(each.name)}`, each.id]));
  const byName = new Map(pages.map((each) => [each.name.trim().toLowerCase(), each.id]));
  const said = namedBy(page, byAddress, byName);
  const ring = (p: PageEntry) => (p.id === YOU ? 0 : p.ring);
  const found = kinds.flatMap((group) => group.pages);
  return RELATION_GROUPS.map((group) => ({
    id: group.id,
    label: relationLabel(page, group.id),
    pages: found
      .filter((connection) => relationGroup(page, connection.page, said, byAddress, connection.relation, byName) === group.id)
      .sort((a, b) => ring(a.page) - ring(b.page) || a.page.name.localeCompare(b.page.name)),
  })).filter((group) => group.pages.length > 0);
}
