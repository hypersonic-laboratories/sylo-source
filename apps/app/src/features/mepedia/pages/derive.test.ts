// Pages worked out from notes (./derive): one page per subject as names are compared, its notes newest first, rings by the rank of a
// score that halves every sixty days, sixty drawn, a connection for each pair a note names, and the notes that name no one as You's.

import { growth } from "@sylo/growth";
import { subjectKey } from "@sylo/protocol/client/keeping";
import { describe, expect, it } from "vitest";
import type { Kind } from "../types";

import { type About, type AboutNote, DRAWN, derivePages, freshness, HALF_LIFE, INNER, keyedPageIds, pageId, SECOND } from "./derive";
import { DerivedPages } from "./derived";

const NOW = Date.UTC(2026, 9, 13, 9, 41);
const DAY = 86_400_000;
/** The test timeout is only for a hang: a loaded runner must not be what trips it. */
const HANG_MS = 60_000;

let made = 0;
/** A note written `days` ago about `about` ("kind:Name", as your Sylo's flag writes a subject). */
function note(days: number, text: string, ...about: string[]): AboutNote {
  const subjects: About[] = about.map((each) => {
    const [kind, name] = each.split(":") as [Kind, string];
    return { kind, name };
  });
  return { id: `n${++made}`, text, at: NOW - days * DAY, ...(subjects.length ? { about: subjects } : {}) };
}

/** The same notes in another order, the same every run. */
function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  let seed = 7;
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const j = seed % (i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

describe("a subject's page", () => {
  it("is one page for one subject written two ways, spelt and kinded as its newest fact has it", () => {
    const notes = [
      note(9, "Ana likes the window seat", "person:ana"),
      note(2, "Ana moved to Porto", "person:Ana"),
      note(5, "ANA  is vegetarian", "person:ＡＮＡ"),
    ];
    const { pages, you } = derivePages(notes, NOW);
    expect(pages).toHaveLength(1);
    expect(you).toEqual([]);
    expect(pages[0]?.name).toBe("Ana");
    expect(pages[0]?.notes.map((each) => each.text)).toEqual(["Ana moved to Porto", "ANA  is vegetarian", "Ana likes the window seat"]);
    // white space and width are not a second subject either
    expect(subjectKey("  Casa   Lume ")).toBe(subjectKey("casa lume"));
    expect(subjectKey("Ana")).not.toBe(subjectKey("Ana S."));
  });

  it("takes the newest fact's kind where its facts disagree, which the store's rule never lets them", () => {
    const { pages } = derivePages([note(9, "Porto is where Ana lives", "place:Porto"), note(1, "Porto won on Sunday", "interest:porto")], NOW);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ name: "porto", kind: "interest" });
    // and by when a note was last changed, not when it was first written
    const older = { ...note(1, "Porto is a city", "place:Porto") };
    const changed = { ...note(30, "Porto, the team", "interest:PORTO"), changed: NOW - DAY / 2 };
    expect(derivePages([older, changed], NOW).pages[0]).toMatchObject({ name: "PORTO", kind: "interest" });
  });

  it("orders a page's facts newest first by when each was last written, and two of one moment by id", () => {
    const first = { id: "b", text: "second by id", at: NOW - DAY, about: [{ name: "Ana", kind: "person" as const }] };
    const second = { id: "a", text: "first by id", at: NOW - DAY, about: [{ name: "Ana", kind: "person" as const }] };
    const edited = { id: "c", text: "old, changed today", at: NOW - 90 * DAY, changed: NOW, about: [{ name: "Ana", kind: "person" as const }] };
    const { pages } = derivePages([first, second, edited], NOW);
    expect(pages[0]?.notes.map((each) => each.id)).toEqual(["c", "a", "b"]);
    expect(pages[0]?.at).toBe(NOW);
    expect(pages[0]?.newest).toBe("old, changed today");
  });

  it("says under its name only its kind's word and how many facts, and holds its newest fact's words", () => {
    const { pages } = derivePages(
      [note(3, "Casa Lume has a quiet back room", "place:Casa Lume"), note(1, "Casa Lume closes on Mondays", "place:Casa Lume")],
      NOW,
    );
    expect(pages[0]?.second).toBe("Place · 2 facts");
    expect(pages[0]?.newest).toBe("Casa Lume closes on Mondays");
    expect(derivePages([note(1, "Rui runs the bakery", "person:Rui")], NOW).pages[0]?.second).toBe("Person · 1 fact");
  });
});

describe("a fact's subjects", () => {
  it("puts a fact that names three subjects on all three pages, each connected to the other two once", () => {
    const three = note(1, "Ana and Rui met at Casa Lume", "person:Ana", "person:Rui", "place:Casa Lume");
    const { pages, you } = derivePages([three, note(4, "Rui again, with Ana", "person:Rui", "person:Ana")], NOW);
    expect(you).toEqual([]);
    expect(pages.map((page) => page.name).sort()).toEqual(["Ana", "Casa Lume", "Rui"]);
    const byName = new Map(pages.map((page) => [page.name, page]));
    const idOf = (name: string) => byName.get(name)?.id;
    for (const page of pages) expect(page.notes).toContain(three);
    // two people named together are connected only where a note states a relation, whatever its words say ("met" is a word)
    expect(byName.get("Ana")?.links).toEqual([idOf("Casa Lume")]);
    expect(byName.get("Rui")?.links).toEqual([idOf("Casa Lume")]);
    expect(byName.get("Casa Lume")?.links).toEqual([idOf("Ana"), idOf("Rui")]);
    // no page is connected to itself
    for (const page of pages) expect(page.links).not.toContain(page.id);
  });

  it("connects two people named together once, where a note states a relation: named twice, linked once", () => {
    const stated = { ...note(1, "Ana and Rui met at Casa Lume", "person:Ana", "person:Rui", "place:Casa Lume"), relation: "knows" as const };
    const { pages } = derivePages([stated, note(4, "Rui again, with Ana", "person:Rui", "person:Ana")], NOW);
    const byName = new Map(pages.map((page) => [page.name, page]));
    const idOf = (name: string) => byName.get(name)?.id;
    expect(byName.get("Ana")?.links).toEqual([idOf("Rui"), idOf("Casa Lume")]);
    expect(byName.get("Rui")?.links).toEqual([idOf("Ana"), idOf("Casa Lume")]);
  });

  it("lists a page's connections closest first, whatever order its facts name them in", () => {
    // the oldest note names the closest page, the newest the farthest: the order is the rank's, not the notes'
    const notes = [
      note(1, "Bea, about the shed", "project:Shed", "person:Bea"),
      note(30, "Ana, about the shed", "project:Shed", "person:Ana"),
      note(2, "Ana again", "person:Ana"),
      note(3, "Ana once more", "person:Ana"),
    ];
    const { pages } = derivePages(notes, NOW);
    const byName = new Map(pages.map((page) => [page.name, page]));
    expect(pages.map((page) => page.name)).toEqual(["Ana", "Shed", "Bea"]);
    expect(byName.get("Shed")?.links).toEqual([byName.get("Ana")?.id, byName.get("Bea")?.id]);
  });

  it("reads at most three subjects, a subject named twice in one fact once, and no name that compares as empty", () => {
    const many = note(1, "A crowd", "person:Ana", "person:ana", "person: ", "person:Rui", "person:Bea", "person:Caio");
    const { pages } = derivePages([many], NOW);
    expect(pages.map((page) => page.name).sort()).toEqual(["Ana", "Bea", "Rui"]);
    expect(pages.every((page) => page.notes.length === 1)).toBe(true);
    // a note whose only subject has no name names no one: it is You's
    expect(derivePages([note(1, "Blank", "person:   ")], NOW)).toEqual({ pages: [], you: [expect.objectContaining({ text: "Blank" })] });
  });

  it("gives the facts that name no subject to You, newest first, and makes no page of them", () => {
    const notes = [
      note(8, "Takes coffee black"),
      note(1, "Flies out of Pearson"),
      note(3, "Ana is vegetarian", "person:Ana"),
      { ...note(20, "Aisle seat"), about: [] },
    ];
    const { pages, you } = derivePages(notes, NOW);
    expect(you.map((each) => each.text)).toEqual(["Flies out of Pearson", "Takes coffee black", "Aisle seat"]);
    expect(pages.map((page) => page.name)).toEqual(["Ana"]);
    expect(pages[0]?.links).toEqual([]);
  });

  it("puts a fact of the person that names a subject on You's page too: the one note, on both pages", () => {
    const company = note(1, "Hollowmere Laboratories is your company.", "org:Hollowmere Laboratories");
    const { pages, you } = derivePages(
      [company, note(2, "Hollowmere Laboratories builds QUOLL", "org:Hollowmere Laboratories"), note(3, "Ana is vegetarian", "person:Ana")],
      NOW,
    );
    expect(you.map((each) => each.id)).toEqual([company.id]);
    expect(pages.find((page) => page.name === "Hollowmere Laboratories")?.notes.map((each) => each.id)).toContain(company.id);
    expect(pages.find((page) => page.name === "Ana")?.notes).toHaveLength(1);
  });

  it("makes one page of one subject alone, in the inner ring, drawn, connected to nothing", () => {
    const { pages, you } = derivePages([note(400, "Ana is vegetarian", "person:Ana")], NOW);
    expect(you).toEqual([]);
    expect(pages).toEqual([expect.objectContaining({ name: "Ana", kind: "person", ring: 1, indexOnly: false, links: [] })]);
  });

  it("makes nothing of no facts", () => {
    expect(derivePages([], NOW)).toEqual({ pages: [], you: [] });
  });
});

describe("how close a page sits", () => {
  it("counts each fact for 1 as it is written and half as much every sixty days, by when it was last changed", () => {
    expect(freshness({ at: NOW }, NOW)).toBe(1);
    expect(freshness({ at: NOW - HALF_LIFE }, NOW)).toBeCloseTo(0.5, 12);
    expect(freshness({ at: NOW - 2 * HALF_LIFE }, NOW)).toBeCloseTo(0.25, 12);
    expect(freshness({ at: NOW - 3 * HALF_LIFE, changed: NOW - HALF_LIFE }, NOW)).toBeCloseTo(0.5, 12);
    // a note dated after this device's clock counts for 1, never more
    expect(freshness({ at: NOW + 5 * DAY }, NOW)).toBe(1);
    const { pages } = derivePages([note(0, "today", "person:Ana"), note(60, "two months ago", "person:Ana"), note(120, "four months ago", "person:Ana")], NOW);
    expect(pages[0]?.score).toBeCloseTo(1.75, 12);
  });

  it("ranks by the sum, so one fresh fact outranks three old ones, and many fresh ones outrank one", () => {
    const old = [note(180, "a", "person:Old"), note(181, "b", "person:Old"), note(182, "c", "person:Old")];
    const { pages } = derivePages([...old, note(1, "d", "person:Fresh"), note(2, "e", "person:Busy"), note(3, "f", "person:Busy")], NOW);
    expect(pages.map((page) => page.name)).toEqual(["Busy", "Fresh", "Old"]);
  });

  it("breaks a tie by name, whatever order the facts came in", () => {
    const tied = ["Dora", "ana", "Caio", "Bea"].map((name) => ({ id: `t-${name}`, text: name, at: NOW - 3 * DAY, about: [{ name, kind: "person" as const }] }));
    const want = ["ana", "Bea", "Caio", "Dora"];
    expect(derivePages(tied, NOW).pages.map((page) => page.name)).toEqual(want);
    expect(derivePages([...tied].reverse(), NOW).pages.map((page) => page.name)).toEqual(want);
    expect(derivePages(shuffled(tied), NOW).pages.map((page) => page.name)).toEqual(want);
  });

  it("puts the first five in the inner ring, the next ten in the second and the rest round the far side", () => {
    // subject 0 is the freshest
    const notes = Array.from({ length: 20 }, (_, at) => note(at, `about ${at}`, `person:P${String(at).padStart(2, "0")}`));
    const { pages } = derivePages(notes, NOW);
    expect(pages.map((page) => page.name)).toEqual(notes.map((each) => each.about?.[0]?.name));
    expect(pages.map((page) => page.ring)).toEqual([...Array(INNER).fill(1), ...Array(SECOND).fill(2), ...Array(5).fill(3)]);
    expect(pages.every((page) => !page.indexOnly)).toBe(true);
  });

  it("draws sixty of sixty-one subjects, and keeps the last in the index only", () => {
    const notes = Array.from({ length: 61 }, (_, at) => note(at, `about ${at}`, `place:P${String(at).padStart(2, "0")}`));
    const { pages } = derivePages(shuffled(notes), NOW);
    expect(pages).toHaveLength(61);
    expect(pages.filter((page) => !page.indexOnly)).toHaveLength(DRAWN);
    expect(pages.filter((page) => page.indexOnly).map((page) => page.name)).toEqual(["P60"]);
    expect(pages[60]?.ring).toBe(3);
    expect(pages[59]).toMatchObject({ name: "P59", indexOnly: false });
    // and sixty of sixty: none is left out
    expect(derivePages(notes.slice(0, 60), NOW).pages.some((page) => page.indexOnly)).toBe(false);
  });

  it("moves no page when only the clock moves: every score halves in sixty days, and the order and rings stay", () => {
    const notes = [
      ...Array.from({ length: 22 }, (_, at) => note(at * 7, `about ${at}`, `person:P${String(at).padStart(2, "0")}`, `place:Q${at % 4}`)),
      note(1, "no one"),
    ];
    const today = derivePages(notes, NOW);
    const later = derivePages(notes, NOW + HALF_LIFE);
    expect(later.pages.map((page) => [page.id, page.ring, page.indexOnly, page.links])).toEqual(
      today.pages.map((page) => [page.id, page.ring, page.indexOnly, page.links]),
    );
    today.pages.forEach((page, at) => expect(later.pages[at]?.score).toBeCloseTo(page.score / 2, 10));
    expect(later.you).toEqual(today.you);
    // a note written since does move them
    const since = derivePages([...notes, { id: "since", text: "new", at: NOW + HALF_LIFE, about: [{ name: "P21", kind: "person" }] }], NOW + HALF_LIFE);
    expect(since.pages.findIndex((page) => page.name === "P21")).toBeLessThan(today.pages.findIndex((page) => page.name === "P21"));
  });
});

describe("the same facts", () => {
  const notes = [
    ...Array.from({ length: 70 }, (_, at) => note(at % 11, `fact ${at}`, `person:P${at % 23}`, ...(at % 3 === 0 ? [`place:Q${at % 5}`] : []))),
    note(2, "no one"),
    note(2, "no one either"),
  ];

  it("make the same pages in any order, with nothing of the first read left in the second", () => {
    const one = derivePages(notes, NOW);
    expect(derivePages(shuffled(notes), NOW)).toEqual(one);
    expect(derivePages([...notes].reverse(), NOW)).toEqual(one);
    expect(derivePages(notes, NOW)).toEqual(one);
  });

  it("give each page an id made from its compared name: the same for every spelling, safe in a route, and never the name", () => {
    const { pages } = derivePages(
      [note(1, "x", "person:Ana Souza"), note(2, "y", "place:Café São João"), note(3, "z", "person:import"), note(3, "w", "person:history")],
      NOW,
    );
    for (const page of pages) {
      expect(page.id).toMatch(/^s-[0-9a-f]{16}$/);
      expect(encodeURIComponent(page.id)).toBe(page.id);
      expect(page.id).toBe(pageId(subjectKey(page.name)));
      expect(page.id.toLowerCase()).not.toContain(subjectKey(page.name).slice(0, 3));
    }
    expect(new Set(pages.map((page) => page.id)).size).toBe(4);
    expect(pageId(subjectKey("ANA SOUZA"))).toBe(pageId(subjectKey("ana  souza")));
    // an id is never a route of the tab's own, whatever a subject is called
    for (const word of ["you", "import", "forget", "remove", "keeping", "history"]) expect(pageId(subjectKey(word))).not.toBe(word);
    // no two of a few thousand names share one
    const many = new Set(Array.from({ length: 6000 }, (_, at) => pageId(subjectKey(`Subject ${at}`))));
    expect(many.size).toBe(6000);
  });

  it("can key its ids, so a route in a report can't be matched against a list of names by anyone without the key", () => {
    const notes = [note(1, "x", "person:Ana"), { ...note(2, "y", "place:Porto", "person:Ana"), by: "you" as const }];
    const plain = derivePages(notes, NOW).pages;
    const keyed = derivePages(notes, NOW, keyedPageIds("one device's key")).pages;
    const other = derivePages(notes, NOW, keyedPageIds("another device's key")).pages;
    // anyone can work out the unkeyed id of a common name; the keyed one depends on the key too
    expect(plain.find((page) => page.name === "Ana")?.id).toBe(pageId(subjectKey("Ana")));
    for (const page of keyed) {
      expect(page.id).toMatch(/^s-[0-9a-f]{16}$/);
      expect(plain.map((each) => each.id)).not.toContain(page.id);
      expect(other.map((each) => each.id)).not.toContain(page.id);
    }
    // the same key, the same ids on every read, every spelling one id
    expect(derivePages([...notes].reverse(), NOW, keyedPageIds("one device's key")).pages).toEqual(keyed);
    expect(keyedPageIds("k")(subjectKey("ANA"))).toBe(keyedPageIds("k")(subjectKey("ana")));
    // and the source over the notes uses the ids it is given, links and all
    const source = new DerivedPages({ subscribe: () => () => undefined, getNotes: () => notes }, () => NOW, keyedPageIds("one device's key"));
    const entries = source.getState().pages.filter((page) => page.id !== "you");
    expect(entries.map((page) => page.id).sort()).toEqual(keyed.map((page) => page.id).sort());
    expect(entries.flatMap((page) => page.links.map((link) => link.to)).every((to) => entries.some((page) => page.id === to))).toBe(true);
  });

  it("keys ids so that two of one device's routes can't be matched to names without its key (review)", () => {
    // the attack on a hash keyed by putting the key first: each step of a simple hash can be undone, so an id and a guessed name
    // give back the hash's state just after the key, and two ids whose guesses give back the same state are both named
    const inverse = (a: number): number => {
      let x = a;
      for (let i = 0; i < 5; i++) x = Math.imul(x, 2 - Math.imul(a, x));
      return x >>> 0;
    };
    const unshift = (h: number, by: number): number => {
      let x = h;
      for (let s = by; s < 32; s += by) x = h ^ (x >>> by);
      return x >>> 0;
    };
    const before = (half: string, tail: string): number => {
      let h = parseInt(half, 16) >>> 0;
      h = unshift(h, 12);
      h = Math.imul(h, inverse(0x2c1b3c6d)) >>> 0;
      h = unshift(h, 15);
      for (let i = tail.length - 1; i >= 0; i--) h = (Math.imul(h, inverse(16777619)) ^ tail.charCodeAt(i)) >>> 0;
      return h;
    };
    const state = (id: string, name: string): string => `${before(id.slice(2, 10), `\u0000${name}`)}:${before(id.slice(10, 18), `\u0000${name}`)}`;
    const ids = keyedPageIds("a key nobody else holds");
    const ana = ids(subjectKey("Ana"));
    const rui = ids(subjectKey("Rui"));
    expect(ana).toMatch(/^s-[0-9a-f]{16}$/);
    const guesses = ["ana", "bea", "rui", "porto", "lisbon"];
    const matched = guesses.flatMap((a) => guesses.filter((b) => b !== a && state(ana, a) === state(rui, b)).map((b) => `${a}+${b}`));
    expect(matched).toEqual([]);
  });

  it("tells two names apart even if they made one id, the same way on every read", () => {
    const same = () => "s-same";
    const one = derivePages([note(1, "x", "person:Bea"), note(2, "y", "person:Ana")], NOW, same);
    expect(one.pages.map((page) => [page.name, page.id])).toEqual([
      ["Bea", "s-same-2"],
      ["Ana", "s-same"],
    ]);
    expect(derivePages([note(2, "y", "person:Ana"), note(1, "x", "person:Bea")], NOW, same).pages.map((page) => page.id)).toEqual(["s-same-2", "s-same"]);
  });

  // Facts naming three subjects each, over a pool of subjects as the count grows
  const manyFacts = (count: number) => {
    const kinds: Kind[] = ["person", "place", "project"];
    return Array.from({ length: count }, (_, at) => ({
      id: `m${at}`,
      text: `fact ${at}`,
      at: NOW - (at % 400) * DAY,
      about: kinds.map((kind, k) => ({ kind, name: `${kind} ${(at * (k + 3)) % 700}` })),
    }));
  };

  it("stay quick at the most facts a Sylo keeps: two thousand, three subjects each", () => {
    const most = manyFacts(2000);
    const { pages, you } = derivePages(most, NOW);
    expect(you).toEqual([]);
    expect(pages).toHaveLength(new Set(most.flatMap((each) => each.about.map((subject) => subjectKey(subject.name)))).size);
    expect(pages.filter((page) => !page.indexOnly)).toHaveLength(DRAWN);
    expect(pages.reduce((sum, page) => sum + page.notes.length, 0)).toBe(6000);
    // a page lists a connection once however many notes name the pair
    for (const page of pages) expect(new Set(page.links).size).toBe(page.links.length);
  });

  // A wall-clock bound on one run measures the runner's load, not the work. Two hundred facts ten times over and two thousand do the same total
  // work if the cost is the facts' own: the ratio is about 1 then, and about 10 for work that compares every fact with every other.
  it(
    "works the pages out in the time its facts take, not their pairs",
    () => {
      const { small, large, ratio } = growth((count) => {
        const facts = manyFacts(count);
        return () => void derivePages(facts, NOW);
      }, 200);
      expect(ratio, `200 facts ten times over took ${small} ms, 2,000 took ${large} ms`).toBeLessThan(4);
    },
    HANG_MS,
  );
});

describe("a page's preview", () => {
  it("is its newest fact's words, and never a sensitive fact's", () => {
    const secret: AboutNote = { ...note(1, "Takes lithium every morning", "person:Ana"), sensitive: true };
    const [page] = derivePages([secret, note(5, "Ana is vegetarian", "person:Ana")], NOW).pages;
    expect(page?.newest).toBe("Ana is vegetarian");
    const [alone] = derivePages([secret], NOW).pages;
    expect(alone?.newest).toBe("Sensitive facts");
    expect(alone?.newest).not.toContain("lithium");
  });
});

describe("a fact that is the person's and names a subject that makes no page", () => {
  it("stands once on You's page, not twice", () => {
    const home = note(1, "You live in Oakland.", "place:Oakland");
    const { pages, you } = derivePages([home], NOW, pageId, () => false);
    expect(pages).toEqual([]);
    expect(you).toEqual([home]);
  });
});
