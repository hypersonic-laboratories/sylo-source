// Every row and every word Data controls shows of what your Sylo keeps (./view), built for every kind of Mepedia source, and held to what
// the page may offer and may claim: a row only where Mepedia draws the page it opens, one row for the one page that holds what is kept (never
// the export or the way to forgetting a second time), and no sentence that says more than Mepedia's own pages do.
import { describe, expect, it } from "vitest";

import { IMPORT_FROM } from "../../mepedia/assistants";
import type { KeepingSource } from "../../mepedia/keeping/source";
import { hasMemory } from "../../mepedia/memory-view";
import { type BringsSource, leadsBackToList, type MepediaSource, type NotedDoes, type NotedSource, type NotedState } from "../../mepedia/noted/source";
import { NO_PARTS, type PagesSource } from "../../mepedia/pages/source";

import { type DataCut, type DataRowsView, dataHint, dataView, MEPEDIA_HREF, type MepediaPage, opens } from "./view";

const NAME = "Sylo";
const NAMES = ["Sylo", "your Sylo", "ada"];
const CUT: DataCut = { notes: true, keeping: true };
const PAGES: readonly MepediaPage[] = ["memory", "import"];

const reads: NotedSource = {
  subscribe: () => () => undefined,
  getState: (): NotedState => ({ status: "ready", lines: [], more: false }),
  loadMore: () => undefined,
  refresh: () => Promise.resolve(),
};
const forgets: NotedSource = { ...reads, does: {} as NotedDoes };
const brings = { ...reads, does: {} } as unknown as BringsSource;
const keeping = { subscribe: () => () => undefined, getState: () => ({ status: "ready" }), does: {} } as unknown as KeepingSource;

/** The pages over the notes: the globe, which every source has, with no part beyond them. */
const pages: PagesSource = {
  subscribe: () => () => undefined,
  getState: () => ({ pages: [], loading: false }),
  has: NO_PARTS,
  noun: "fact",
  samples: false,
};

/** A build with a backend's Mepedia: the pages its notes make, a list that can forget, bring lines in and has the setting. */
const live: MepediaSource = { noted: forgets, hasPages: false, pages, brings, keeping };

/** Every kind of source there could be: with and without pages, forgetting, bringing in and the setting. */
const SOURCES: MepediaSource[] = [true, false].flatMap((hasPages) =>
  [true, false].flatMap((canForget) =>
    [true, false].flatMap((canBring) =>
      [true, false].map((hasSetting) => ({
        noted: canForget ? forgets : reads,
        hasPages,
        pages,
        ...(canBring ? { brings } : {}),
        ...(hasSetting ? { keeping } : {}),
      })),
    ),
  ),
);

const rowsOf = (view: DataRowsView): MepediaPage[] => (view.memory?.rows ?? []).map((row) => row.page);

/** Every sentence a view holds, wherever it is drawn or read out. */
function wordsOf(view: DataRowsView): string[] {
  return [view.memory?.title, view.memory?.note, ...(view.memory?.rows ?? []).flatMap((row) => [row.title, row.line, row.hint])].filter(
    (words): words is string => words !== undefined,
  );
}

/** Every sentence there is, for every source, name and cut. */
function everySentence(name: string): Set<string> {
  const all = new Set<string>();
  for (const cut of [CUT, { notes: true, keeping: false }, { notes: false, keeping: true }]) {
    all.add(dataHint(cut, name));
    for (const source of SOURCES) for (const words of wordsOf(dataView(source, { name, cut }))) all.add(words);
  }
  return all;
}

describe("the rows", () => {
  it("a build with a backend's Mepedia has Memory: the one page that holds what Sylo keeps, and Import memory", () => {
    expect(dataView(live, { name: NAME, cut: CUT })).toEqual({
      memory: {
        title: "Memory",
        note: "Your facts live in Mepedia, so these open there.",
        rows: [
          {
            page: "memory",
            href: "/mepedia/memory",
            title: "Memory settings",
            line: "What Sylo keeps, and exporting or forgetting your facts",
            hint: "Closes Settings and opens Memory in Mepedia",
          },
          {
            page: "import",
            href: "/mepedia/import",
            title: "Import memory",
            line: "From ChatGPT and others, into Mepedia",
            hint: "Closes Settings and opens Mepedia’s import",
          },
        ],
      },
    });
  });

  it("a row is there exactly where Mepedia's own rule draws the page it opens, for every kind of source", () => {
    for (const source of SOURCES) {
      const drawn = PAGES.filter((page) => !leadsBackToList(["(app)", "mepedia", page], source));
      expect(rowsOf(dataView(source, { name: NAME, cut: CUT }))).toEqual(drawn);
      for (const page of PAGES) expect(opens(source, page)).toBe(drawn.includes(page));
      // Memory's row and Memory's own button in Mepedia are drawn by the one rule
      expect(rowsOf(dataView(source, { name: NAME, cut: CUT })).includes("memory")).toBe(hasMemory(source));
    }
    // a source that only reads, with nothing to bring in or set, has no row at all
    expect(SOURCES.filter((source) => rowsOf(dataView(source, { name: NAME, cut: CUT })).length === 0)).toHaveLength(2);
  });

  it("each row opens the page it was checked for, and no other address", () => {
    for (const source of SOURCES) {
      for (const row of dataView(source, { name: NAME, cut: CUT }).memory?.rows ?? []) {
        expect(row.href).toBe(MEPEDIA_HREF[row.page]);
        expect(row.href).toBe(`/mepedia/${row.page}`);
        expect(leadsBackToList(["(app)", ...row.href.slice(1).split("/")], source), row.href).toBe(false);
      }
    }
  });

  it("the export and Forget everything are Memory's alone: nothing of them is a row or a word here", () => {
    for (const source of SOURCES) {
      const view = dataView(source, { name: NAME, cut: CUT });
      expect(Object.keys(view).filter((key) => key !== "memory")).toEqual([]);
      expect(wordsOf(view).join(" ")).not.toMatch(/Markdown|JSON|\d/);
      expect(rowsOf(view).filter((page) => page === "memory").length).toBeLessThanOrEqual(1);
    }
  });

  it("a build without the Mepedia tab, or with the rows switched off, has none of them", () => {
    expect(dataView(undefined, { name: NAME, cut: CUT })).toEqual({});
    for (const source of SOURCES) {
      expect(dataView(source, { name: NAME, cut: { notes: false, keeping: true } })).toEqual({});
      expect(dataView(source, { name: NAME, cut: { notes: false, keeping: false } })).toEqual({});
    }
  });

  it("a build without the setting's part of Memory has Memory's row only where the page still holds something: facts that can be forgotten", () => {
    for (const source of SOURCES) {
      const without = rowsOf(dataView(source, { name: NAME, cut: { notes: true, keeping: false } }));
      expect(without.includes("memory")).toBe(source.noted.does !== undefined);
      expect(without.includes("import")).toBe(source.brings !== undefined);
    }
    // and pages that export keep it too (the sample pages' Export all pages)
    const exports: MepediaSource = { noted: reads, hasPages: true, pages: { ...pages, has: { ...NO_PARTS, export: true } } };
    expect(rowsOf(dataView(exports, { name: NAME, cut: { notes: true, keeping: false } }))).toEqual(["memory"]);
  });
});

describe("every sentence", () => {
  it("is one of these, for every source and cut", () => {
    expect([...everySentence(NAME)].sort()).toEqual(
      [
        "Closes Settings and opens Memory in Mepedia",
        "Closes Settings and opens Mepedia’s import",
        "Delete your account and chats",
        "From ChatGPT and others, into Mepedia",
        "Import memory",
        "Memory",
        "Memory settings",
        "The facts Sylo keeps about you, and deleting your account",
        "What Sylo keeps, and exporting or forgetting your facts",
        "Your facts live in Mepedia, so these open there.",
      ].sort(),
    );
  });

  it("reads right with any name, at the start of a sentence and inside one", () => {
    const yours = [...everySentence("your Sylo")];
    expect(yours).toContain("What your Sylo keeps, and exporting or forgetting your facts");
    expect(yours).toContain("The facts your Sylo keeps about you, and deleting your account");
    // never a sentence that opens on a small letter, or a name left out
    for (const name of NAMES) {
      for (const words of everySentence(name)) {
        expect(words, words).toMatch(/^[A-Z]/);
        expect(words, words).not.toMatch(/undefined|\$\{|\s{2,}|^\s|\s$/);
      }
    }
  });

  it("says nothing Mepedia's own pages don't: no export or wipe of everything, nothing gone for good, no pod, no keys, no model", () => {
    for (const name of NAMES) {
      for (const words of everySentence(name)) {
        expect(words, words).not.toMatch(/whole account|all (?:of )?your data|your data|everything (?:in|about|you\b)|download/i);
        expect(words, words).not.toMatch(/\bwipe|\berase|\bpurge|\bdestroy/i);
        // forgetting is described by the page that forgets, before its hold: nothing of it here
        expect(words, words).not.toMatch(
          /everywhere|backup|for good|forever|permanent|can(?:’|')?t (?:be )?(?:come|brought|put|undone)|cannot|never|no longer|nothing (?:is left|remains|left)|gone\b/i,
        );
        expect(words, words).not.toMatch(/at once|immediately|instantly|right away/i);
        expect(words, words).not.toMatch(/\bpod\b|sealed|\bseal\b|\bkeys?\b|encrypt|unopenable|private|secure|safe\b/i);
        expect(words, words).not.toMatch(/\bmodel\b|provider|OpenRouter|\bAI\b|\bagents?\b|\bassistants?\b|\bbots?\b|\bmachines?\b/i);
        expect(words, words).not.toContain("—");
        // an account is only ever deleted by Delete account, which Settings' own row for this page names and no row here does
        if (/delet/i.test(words)) expect([dataHint(CUT, name), dataHint({ notes: false, keeping: false }, name)]).toContain(words);
      }
    }
  });

  it("a row that leaves Settings says so in its hint, and names where it goes", () => {
    for (const source of SOURCES) {
      for (const row of dataView(source, { name: NAME, cut: CUT }).memory?.rows ?? []) {
        expect(row.hint, row.page).toMatch(/^Closes Settings and opens .*Mepedia/);
      }
    }
  });

  it("names an app Import really offers", () => {
    // "From ChatGPT and others": Import's own list opens with it and holds more
    expect(IMPORT_FROM[0]).toBe("ChatGPT");
    expect(IMPORT_FROM.length).toBeGreaterThan(1);
  });

  it("Settings' own row says what the page holds: the facts only where their rows show", () => {
    expect(dataHint(CUT, NAME)).toBe("The facts Sylo keeps about you, and deleting your account");
    expect(dataHint({ notes: true, keeping: false }, NAME)).toBe("The facts Sylo keeps about you, and deleting your account");
    expect(dataHint({ notes: false, keeping: true }, NAME)).toBe("Delete your account and chats");
  });
});
