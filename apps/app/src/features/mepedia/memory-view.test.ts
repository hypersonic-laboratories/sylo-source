// What Memory (./MemoryScreen) shows of the facts themselves (./memory-view), for every state of the list, held to what the page may claim:
// a number only where this device knows it now, and no sentence that says more than Mepedia's own pages do. The list is in that file's header.
import { describe, expect, it } from "vitest";

import type { KeepingSource } from "./keeping/source";
import { FORGET_HREF, factsView, hasMemory, keptCount, MEMORY_HREF, memoryTitle } from "./memory-view";
import { leadsBackToList, type MepediaSource, type NotedDoes, type NotedLine, type NotedSource, type NotedState, type NotedStatus } from "./noted/source";
import { NO_PARTS, type PagesSource } from "./pages/source";

const NAME = "Sylo";
const NAMES = ["Sylo", "your Sylo", "ada"];
const NBSP = String.fromCharCode(160);
const STATUSES: readonly NotedStatus[] = ["loading", "checking", "loadingMore", "ready", "unreachable", "unavailable", "offline", "locked", "busy"];

const line = (n: number): NotedLine => ({ id: `note-${n}`, text: `A fact (${n})`, at: 1_000 + n, by: "sylo" });
const lines = (count: number): NotedLine[] => Array.from({ length: count }, (_, i) => line(i));
const listed = (status: NotedStatus, count: number, more = false, total?: number): NotedState => ({
  status,
  lines: lines(count),
  more,
  ...(total === undefined ? {} : { total }),
});

const reads: NotedSource = {
  subscribe: () => () => undefined,
  getState: () => listed("ready", 0),
  loadMore: () => undefined,
  refresh: () => Promise.resolve(),
};
const forgets: NotedSource = { ...reads, does: {} as NotedDoes };
const keeping = { subscribe: () => () => undefined, getState: () => ({ status: "ready" }), does: {} } as unknown as KeepingSource;
const pages: PagesSource = { subscribe: () => () => undefined, getState: () => ({ pages: [], loading: false }), has: NO_PARTS, noun: "fact", samples: false };
const exporting: PagesSource = { ...pages, has: { ...NO_PARTS, export: true } };

const live: MepediaSource = { noted: forgets, hasPages: false, pages, keeping };
const readsOnly: MepediaSource = { noted: reads, hasPages: false, pages };
const setsOnly: MepediaSource = { ...readsOnly, keeping };

/** Every state the list can be in, as far as the page reads it: each status, with no facts, one, some, and older ones to load. */
const STATES: NotedState[] = STATUSES.flatMap((status) => [
  listed(status, 0),
  listed(status, 1),
  listed(status, 14),
  listed(status, 50, true),
  listed(status, 50, true, 130),
  listed(status, 50, true, 50),
  listed(status, 50, true, 20),
]);

const wordsOf = (state: NotedState | undefined, name = NAME): string[] => {
  const view = factsView(live, state, name);
  if (view === undefined) return [];
  return [view.title, view.exports.title, view.exports.line, view.forget.title, view.forget.line, view.forget.hint, view.kept].filter(
    (words): words is string => words !== undefined,
  );
};
const everySentence = (name: string): Set<string> => new Set([memoryTitle(), ...STATES.flatMap((state) => wordsOf(state, name)), ...wordsOf(undefined, name)]);

describe("whether there is a Memory page", () => {
  it("is there for the setting, for facts that can be forgotten, and for pages that export; importing alone is the + beside it", () => {
    expect(hasMemory(live)).toBe(true);
    expect(hasMemory({ ...readsOnly, keeping })).toBe(true);
    expect(hasMemory({ ...readsOnly, noted: forgets })).toBe(true);
    expect(hasMemory({ ...readsOnly, pages: exporting })).toBe(true);
    expect(hasMemory(readsOnly)).toBe(false);
    expect(hasMemory({ ...readsOnly, brings: {} } as never)).toBe(false);
  });

  it("is the tab's own rule for the page's route, so its button never opens a page that leads back to the globe", () => {
    for (const source of [live, readsOnly, { ...readsOnly, keeping }, { ...readsOnly, noted: forgets }, { ...readsOnly, pages: exporting }]) {
      expect(leadsBackToList(["(app)", ...MEMORY_HREF.slice(1).split("/")], source)).toBe(!hasMemory(source));
    }
  });
});

describe("Your facts", () => {
  it("is the export, the way to forgetting them all, and how many are kept", () => {
    expect(factsView(live, listed("ready", 14), NAME)).toEqual({
      title: "Your facts",
      exports: { title: "Export your facts", line: "Your facts as a file, made on this device. Not your whole account." },
      forget: {
        href: "/mepedia/forget",
        title: "Forget everything Sylo noted",
        line: "Every fact, after you confirm.",
        hint: "Opens a page that asks before forgetting every fact",
        disabled: false,
      },
      kept: `Sylo keeps 14${NBSP}facts about you.`,
    });
  });

  it("belongs to a source that can forget, and to no other: the export and Forget everything come together", () => {
    for (const state of STATES) {
      expect(factsView(readsOnly, state, NAME)).toBeUndefined();
      expect(factsView(setsOnly, state, NAME)).toBeUndefined();
      expect(factsView(live, state, NAME)).toBeDefined();
    }
    // and its last row opens a page the tab draws for that source
    expect(leadsBackToList(["(app)", ...FORGET_HREF.slice(1).split("/")], live)).toBe(false);
  });

  it("keeps its rows whatever the list's state: nothing comes or goes but the number and what Forget everything says", () => {
    const still = (state: NotedState | undefined) => {
      const view = factsView(live, state, NAME);
      return view === undefined ? undefined : { ...view, kept: undefined, forget: { ...view.forget, line: "", disabled: false } };
    };
    const first = still(listed("ready", 14));
    for (const state of STATES) expect(still(state), state.status).toEqual(first);
    expect(still(undefined)).toEqual(first);
  });
});

describe("the number of facts", () => {
  it("is the list as your Sylo has it now, whole, or its own total while older facts are still to load", () => {
    for (const status of ["ready", "loadingMore"] as const) {
      expect(keptCount(listed(status, 0))).toBe(0);
      expect(keptCount(listed(status, 1))).toBe(1);
      expect(keptCount(listed(status, 14))).toBe(14);
      expect(keptCount(listed(status, 50, true, 130))).toBe(130);
    }
  });

  it("is never counted from a part of the list: with older facts to load and no total that says more, there is no number", () => {
    for (const status of ["ready", "loadingMore"] as const) {
      expect(keptCount(listed(status, 50, true))).toBeUndefined();
      expect(keptCount(listed(status, 50, true, 50))).toBeUndefined();
      expect(keptCount(listed(status, 50, true, 20))).toBeUndefined();
      // and a whole list is counted as listed, whatever total came with it
      expect(keptCount(listed(status, 14, false, 99))).toBe(14);
    }
  });

  it("is never one last read: not connected, sealed, an older Sylo, a read on its way or one that failed has no number, whatever is held", () => {
    for (const status of STATUSES.filter((each) => each !== "ready" && each !== "loadingMore")) {
      for (const state of [listed(status, 0), listed(status, 14), listed(status, 50, true, 130)]) {
        expect(keptCount(state), status).toBeUndefined();
        expect(factsView(live, state, NAME)?.kept, status).toBeUndefined();
        expect(wordsOf(state).join(" "), status).not.toMatch(/\d/);
      }
    }
    // nor before the list has been read at all
    expect(factsView(live, undefined, NAME)?.kept).toBeUndefined();
  });

  it("is said in a whole sentence, the number never parted from its noun", () => {
    const kept = (state: NotedState, name = NAME) => factsView(live, state, name)?.kept;
    expect(kept(listed("ready", 0))).toBe("Nothing noted yet.");
    expect(kept(listed("ready", 1))).toBe(`Sylo keeps 1${NBSP}fact about you.`);
    expect(kept(listed("ready", 2))).toBe(`Sylo keeps 2${NBSP}facts about you.`);
    expect(kept(listed("loadingMore", 50, true, 130))).toBe(`Sylo keeps 130${NBSP}facts about you.`);
    expect(kept(listed("ready", 14), "your Sylo")).toBe(`Your Sylo keeps 14${NBSP}facts about you.`);
    expect(kept(listed("ready", 14), "ada")).toBe(`Ada keeps 14${NBSP}facts about you.`);
  });
});

describe("Forget everything", () => {
  it("takes no press only when this device knows nothing is noted, and says so", () => {
    for (const state of STATES) {
      const forget = factsView(live, state, NAME)?.forget;
      const none = keptCount(state) === 0;
      expect(forget?.disabled, state.status).toBe(none);
      expect(forget?.line, state.status).toBe(none ? "Nothing to forget." : "Every fact, after you confirm.");
    }
    // not connected with no fact read is not "nothing noted": the row leads to the page, which says how it stands
    expect(factsView(live, listed("offline", 0), NAME)?.forget.disabled).toBe(false);
    expect(factsView(live, undefined, NAME)?.forget.disabled).toBe(false);
  });
});

describe("every sentence", () => {
  it("is one of these, for every state of the list", () => {
    expect([...everySentence(NAME)].sort()).toEqual(
      [
        "Every fact, after you confirm.",
        "Export your facts",
        "Forget everything Sylo noted",
        "Memory",
        "Nothing noted yet.",
        "Nothing to forget.",
        "Opens a page that asks before forgetting every fact",
        `Sylo keeps 130${NBSP}facts about you.`,
        `Sylo keeps 14${NBSP}facts about you.`,
        `Sylo keeps 1${NBSP}fact about you.`,
        "Your facts",
        "Your facts as a file, made on this device. Not your whole account.",
      ].sort(),
    );
  });

  it("reads right with any name, at the start of a sentence and inside one", () => {
    const yours = [...everySentence("your Sylo")];
    expect(yours).toContain(`Your Sylo keeps 14${NBSP}facts about you.`);
    expect(yours).toContain("Forget everything your Sylo noted");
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
        // the whole account is named once, to say the export is not of it
        if (/whole account/i.test(words)) expect(words).toMatch(/Not your whole account\.$/);
        expect(words, words).not.toMatch(/all (?:of )?your data|your data|everything (?:in|about|you\b)|download/i);
        expect(words, words).not.toMatch(/\bwipe|\berase|\bpurge|\bdestroy|delet/i);
        // forgetting is described by the page that forgets, before its hold: nothing of it here
        expect(words, words).not.toMatch(
          /everywhere|backup|for good|forever|permanent|can(?:’|')?t (?:be )?(?:come|brought|put|undone)|cannot|never|no longer|nothing (?:is left|remains|left)|gone\b/i,
        );
        expect(words, words).not.toMatch(/at once|immediately|instantly|right away/i);
        expect(words, words).not.toMatch(/\bpod\b|sealed|\bseal\b|\bkeys?\b|encrypt|unopenable|private|secure|safe\b/i);
        expect(words, words).not.toMatch(/\bmodel\b|provider|OpenRouter|\bAI\b|\bagents?\b|\bassistants?\b|\bbots?\b|\bmachines?\b/i);
        expect(words, words).not.toContain("—");
      }
    }
  });
});
