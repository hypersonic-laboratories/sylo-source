// The rebuild invariant, over generated articles: everything derived is thrown away and derived again from the text, and nothing differs.
// Each article is generated twice: once canonically, once written the way a hurried writer would (citations outside the brackets, no
// brackets, odd spacing, rows after the prose), and both must derive the same page.

import { describe, expect, test } from "vitest";
import { formatAddress } from "./address.ts";
import { type DerivedArticle, deriveArticle } from "./article.ts";
import { forgetCitation, renameTarget } from "./write.ts";

/** A small seeded generator, so a failure names the seed that reproduces it. */
function generator(seed: number): { int: (below: number) => number; pick: <T>(list: readonly T[]) => T; chance: (p: number) => boolean } {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below: number): number => Math.floor(next() * below);
  return { int, pick: (list) => list[int(list.length)] as (typeof list)[number], chance: (p) => next() < p };
}

type Random = ReturnType<typeof generator>;

const PREDICATES = ["role", "hobby", "based_in", "employer", "nickname", "favourite_food", "subject_connection", "instrument", "allergy", "diet"];
const VALUES = ["Painter", "Porto", "Sailing on weekends", "Lumen Works", "Mimi", "Green curry", "Your sister", "Cello", "shellfish", "vegetarian"];
const RELATIONS = ["knows", "owns", "works-at", "parent-of", "located-in", "partner-of", "relates-to"];
const TARGETS = ["person/tomas-reed", "pet/biscuit", "org/lumen-works", "place/porto", "project/harbour-mural", "interest/sailing"];
const REFS = ["n1", "n2", "n3", "n4", "n5", "n6"];
const SPANS = ["", "", "", " {2019..}", " {..2021-03}", " {2018-05..2020}"];
const TITLES = ["Career", "Home", "Travel", "Notes", "Family"];
const CLAUSES = ["She moved to Porto", "Dr. Vale treats Biscuit", "They met in 2019", "It costs 2.50 a day", "She paints", "He sails, e.g. in May"];

function citations(random: Random): string[] {
  return [...new Set(Array.from({ length: random.int(3) }, () => random.pick(REFS)))];
}

interface Row {
  readonly head: string;
  readonly value: string;
  readonly cites: readonly string[];
  readonly span: string;
}

function rows(random: Random): Row[] {
  const facts = [...PREDICATES]
    .filter(() => random.chance(0.4))
    .map((predicate) => ({ head: `[fact ${predicate}]`, value: random.pick(VALUES), cites: citations(random), span: random.pick(SPANS) }));
  const links = new Map<string, Row>();
  for (let count = random.int(4); count > 0; count--) {
    const relation = random.pick(RELATIONS);
    const target = random.pick(TARGETS);
    links.set(`${relation} ${target}`, { head: `[link ${relation}]`, value: target, cites: citations(random), span: "" });
  }
  return [...facts, ...links.values()];
}

const marks = (cites: readonly string[]): string => cites.map((ref) => `[^${ref}]`).join("");

function canonicalRow(row: Row): string {
  return `${row.head}: <${[row.value, ...row.cites.map((ref) => `[^${ref}]`)].join(" ")}>${row.span}`;
}

/** The same claim, spelled the way the grammar repairs. */
function hurriedRow(row: Row, random: Random): string {
  const style = random.int(4);
  if (style === 0 && row.cites.length > 0) {
    return `${row.head}: <${row.value}>${marks(row.cites)}${row.span}`;
  }
  if (style === 1) {
    return `${row.head}: ${[row.value, ...row.cites.map((ref) => `[^${ref}]`)].join(" ")}${row.span}`;
  }
  if (style === 2) {
    return `  ${row.head}:<${row.value}${row.cites.map((ref) => ` [^${ref}]`).join("")}>  ${row.span}`;
  }
  return canonicalRow(row);
}

function sentence(random: Random): string {
  const link = random.chance(0.4) ? ` with [[${random.pick(TARGETS)}${random.chance(0.5) ? "|them" : ""}]]` : "";
  return `${random.pick(CLAUSES)}${link}.${marks(citations(random))}`;
}

function paragraph(random: Random): string {
  if (random.chance(0.2)) {
    return Array.from({ length: 1 + random.int(3) }, () => `- ${sentence(random)}`).join("\n");
  }
  return Array.from({ length: 1 + random.int(3) }, () => sentence(random)).join(random.chance(0.3) ? "\n" : " ");
}

function blocks(random: Random): string[] {
  const out = Array.from({ length: random.int(3) }, () => paragraph(random));
  for (const title of TITLES.filter(() => random.chance(0.35))) {
    out.push(`## ${title}${random.chance(0.1) ? marks(citations(random)) : ""}`, ...Array.from({ length: random.int(3) }, () => paragraph(random)));
  }
  return out;
}

function articles(seed: number): { tidy: string; hurried: string } {
  const random = generator(seed);
  const meta = rows(random);
  const prose = blocks(random);
  const tidy = [meta.map(canonicalRow).join("\n"), ...prose].filter((part) => part !== "").join("\n\n");
  const hurriedRows = meta.map((row) => hurriedRow(row, random));
  const cut = random.int(prose.length + 1);
  const hurried = [...prose.slice(0, cut), hurriedRows.join("\n"), ...prose.slice(cut)].filter((part) => part !== "").join("\n\n\n");
  return { tidy, hurried };
}

/** Everything derived except the problems, which say how the text was spelled rather than what it says. */
function page(derived: DerivedArticle): Omit<DerivedArticle, "problems"> {
  const { problems: _problems, ...rest } = derived;
  return rest;
}

const SEEDS = Array.from({ length: 400 }, (_, index) => index + 1);

describe("the rebuild invariant", () => {
  test("generated articles parse, so the invariants below are about real pages", () => {
    const parsed = SEEDS.filter((seed) => deriveArticle(articles(seed).tidy).ok).length;
    expect(parsed).toBeGreaterThan(SEEDS.length * 0.9);
  });

  test.for(SEEDS)("seed %i: deriving again from the same article gives the same page", (seed) => {
    const { tidy, hurried } = articles(seed);
    for (const article of [tidy, hurried]) {
      const first = deriveArticle(article);
      expect(deriveArticle(article)).toEqual(first);
      expect(deriveArticle(structuredClone(article))).toEqual(structuredClone(first));
    }
  });

  test.for(SEEDS)("seed %i: the canonical article derives the same page, with nothing left to repair", (seed) => {
    const { tidy, hurried } = articles(seed);
    const derived = deriveArticle(hurried);
    if (!derived.ok || derived.canonical === null) {
      expect(deriveArticle(tidy).ok).toBe(false);
      return;
    }
    const again = deriveArticle(derived.canonical);
    expect(page(again)).toEqual(page(derived));
    expect(again.problems).toEqual([]);
    expect(again.canonical).toBe(derived.canonical);
    // Written hurriedly or tidily, the same claims are the same page.
    expect(page(deriveArticle(tidy))).toEqual(page(derived));
  });

  test.for(SEEDS)("seed %i: forgetting a note leaves nothing that cites it, and forgetting it again cuts nothing", (seed) => {
    const derived = deriveArticle(articles(seed).tidy);
    if (derived.canonical === null) {
      return;
    }
    expect(forgetCitation(derived.canonical, "n99").article).toBe(derived.canonical);
    for (const ref of derived.citations) {
      const { article } = forgetCitation(derived.canonical, ref);
      const after = deriveArticle(article);
      expect(after.ok).toBe(true);
      expect(after.citations).not.toContain(ref);
      expect(after.facts.every((fact) => !fact.citations.includes(ref))).toBe(true);
      expect(after.links.every((link) => !link.citations.includes(ref))).toBe(true);
      expect(forgetCitation(article, ref).cut).toEqual({ rows: 0, sentences: 0, sections: 0 });
      // Whatever did not cite the note is still there.
      for (const fact of derived.facts.filter((each) => !each.citations.includes(ref))) {
        expect(after.facts).toContainEqual(fact);
      }
    }
  });

  test.for(SEEDS)("seed %i: renaming a page to a new address and back gives the article back", (seed) => {
    const derived = deriveArticle(articles(seed).tidy);
    const target = derived.links[0]?.target;
    if (derived.canonical === null || target === undefined) {
      return;
    }
    const fresh = { type: target.type, slug: `${target.slug}-renamed` };
    const there = renameTarget(derived.canonical, target, fresh);
    expect(there.ok).toBe(true);
    if (!there.ok) {
      return;
    }
    expect(there.article).not.toContain(`${formatAddress(target)}]`);
    expect(there.article).not.toContain(`${formatAddress(target)}|`);
    const back = renameTarget(there.article, fresh, target);
    expect(back.ok && back.article).toBe(derived.canonical);
  });
});
