import { describe, expect, it } from "vitest";
import { answerOf } from "./answer";
import { fold } from "./fold";
import {
  ALL,
  type Answer,
  activeFilter,
  closeLabel,
  filtersFor,
  type KINDS,
  kindsFor,
  layout,
  markRuns,
  nothingFound,
  queryOf,
  ROW_REACH,
  settled,
  stateRoom,
  WORDS,
  windowRuns,
} from "./model";

const all = { conversations: true, messages: true, mepedia: true, tasks: true } as const;
const ready = <R>(rows: readonly R[], more?: boolean): Answer<R> => ({ status: "ready", rows, ...(more ? { more } : null) });
const answers = (over: Partial<Record<(typeof KINDS)[number], Answer<string>>> = {}): Record<(typeof KINDS)[number], Answer<string>> => ({
  conversations: ready([]),
  messages: ready([]),
  mepedia: ready([]),
  tasks: ready([]),
  ...over,
});

describe("filtersFor", () => {
  it("is All and one pill for each kind this build has, in the order of the sections", () => {
    expect(filtersFor(all).map((p) => p.label)).toEqual(["All", "Conversations", "Messages", "Mepedia", "Tasks"]);
    expect(filtersFor({ ...all, messages: false, tasks: false }).map((p) => p.id)).toEqual([ALL, "conversations", "mepedia"]);
  });
  it("has no pills when there is one kind and nothing to choose between", () => {
    expect(filtersFor({ conversations: true, messages: false, mepedia: false, tasks: false })).toEqual([]);
  });
  it("falls back to All when the chosen pill is gone", () => {
    const pills = filtersFor({ ...all, tasks: false });
    expect(activeFilter("tasks", pills)).toBe(ALL);
    expect(activeFilter("mepedia", pills)).toBe("mepedia");
  });
});

describe("queryOf", () => {
  it("trims, cuts to 200 code points and is null for nothing", () => {
    expect(queryOf("  lisbon  ")).toBe("lisbon");
    expect(queryOf("   ")).toBeNull();
    expect(Array.from(queryOf("é".repeat(300)) ?? "")).toHaveLength(200);
  });
});

describe("markRuns", () => {
  it("marks every word found, accents and case aside", () => {
    expect(markRuns("Café Lume in Lisbon", "cafe lisbon")).toEqual([
      { text: "Café", marked: true },
      { text: " Lume in ", marked: false },
      { text: "Lisbon", marked: true },
    ]);
  });
  it("merges overlapping words and leaves a text with no match plain", () => {
    expect(markRuns("Lisbon", "lis lisbon")).toEqual([{ text: "Lisbon", marked: true }]);
    expect(markRuns("Porto", "lisbon")).toEqual([{ text: "Porto", marked: false }]);
  });
});

describe("layout", () => {
  it("under All shows each kind's first five and says how many are hidden", () => {
    const sections = layout(ALL, all, answers({ conversations: ready(["a", "b", "c", "d", "e", "f", "g"]), mepedia: ready(["p"]) }));
    expect(sections.map((s) => s.kind)).toEqual(["conversations", "mepedia"]);
    expect(sections[0]?.rows).toHaveLength(5);
    expect(sections[0]?.hidden).toBe(2);
    expect(sections[1]?.hidden).toBe(0);
  });
  it("under a kind shows that kind alone with every row, and keeps it when empty", () => {
    const sections = layout("conversations", all, answers({ conversations: ready(["a", "b", "c", "d", "e", "f"]) }));
    expect(sections).toHaveLength(1);
    expect(sections[0]?.rows).toHaveLength(6);
    expect(layout("tasks", all, answers())).toHaveLength(1);
  });
  it("keeps a loading or failed kind in All, drops one that found nothing, and keeps messages that can look further back", () => {
    const sections = layout(
      ALL,
      all,
      answers({ messages: { status: "loading" }, tasks: { status: "failed", why: "offline" }, conversations: ready([], true) }),
    );
    expect(sections.map((s) => s.kind)).toEqual(["conversations", "messages", "tasks"]);
  });
  it("leaves out a kind this build doesn't have", () => {
    expect(layout(ALL, { ...all, messages: false }, answers({ messages: ready(["x"]) })).map((s) => s.kind)).not.toContain("messages");
  });
});

describe("settled and nothingFound", () => {
  it("settle when no kind is loading, and find nothing only when every one answered empty", () => {
    const loading = layout(ALL, all, answers({ messages: { status: "loading" } }));
    expect(settled(loading)).toBe(false);
    const empty = layout("conversations", all, answers());
    expect(settled(empty)).toBe(true);
    expect(nothingFound(empty)).toBe(true);
    expect(nothingFound(layout(ALL, all, answers({ tasks: { status: "failed", why: "later" } })))).toBe(false);
    expect(nothingFound(layout(ALL, all, answers({ tasks: ready(["t"]) })))).toBe(false);
  });
});

describe("windowRuns", () => {
  const text =
    "…worry, everything stays private with me and only you and I can see it. The best way to get started is to connect your email, so I can clear the noise";
  const runsFor = (query: string) => markRuns(text, query);
  const plain = (runs: readonly { text: string }[]) => runs.map((run) => run.text).join("");
  it("starts a little before a word found beyond what the row shows, at a word, behind an ellipsis, the word still marked", () => {
    const runs = windowRuns(runsFor("email"));
    expect(runs.find((run) => run.marked)?.text).toBe("email");
    expect(plain(runs).startsWith("…")).toBe(true);
    expect(plain(runs).slice(1)).toBe(text.slice(text.length - plain(runs).length + 1));
    // the word falls within the 44 code points a row shows
    expect(plain(runs).indexOf("email") + 5).toBeLessThanOrEqual(ROW_REACH);
    // the cut falls between words
    expect(text[text.length - plain(runs).length]).toBe(" ");
  });
  it("leaves runs whose first word shows already, or with none, as they are", () => {
    const near = markRuns("Remember the dentist on Tuesday", "dentist");
    expect(windowRuns(near)).toEqual(near);
    const none = markRuns(text, "zebra");
    expect(windowRuns(none)).toEqual(none);
  });
  it("keeps every word found after the cut marked", () => {
    const runs = windowRuns(markRuns("one two three four five six seven eight nine ten eleven twelve email and email", "email"));
    expect(runs.filter((run) => run.marked).map((run) => run.text)).toEqual(["email", "email"]);
  });
});

describe("nothing found, said", () => {
  it("is nothing under All when every kind answered empty and was left out, so the screen says so instead of staying blank", () => {
    expect(layout(ALL, all, answers())).toHaveLength(0);
    expect(nothingFound(layout(ALL, all, answers()))).toBe(true);
  });
});

describe("offline", () => {
  const tabs = ["chat", "mepedia", "things"];
  it("keeps Messages as a kind while the app is offline, though your Sylo can't say it takes search", () => {
    expect(kindsFor({ canSearch: false, offline: false, tabs }).messages).toBe(false);
    expect(kindsFor({ canSearch: false, offline: true, tabs }).messages).toBe(true);
    expect(kindsFor({ canSearch: true, offline: false, tabs }).messages).toBe(true);
  });
  it("answers an offline search with the app's own offline line, and the other kinds still answer, instead of a blank list", () => {
    const failed = answerOf({ kind: "offline", query: "priya" });
    expect(failed).toEqual({ status: "failed", why: "offline" });
    const offlineAnswer: Answer<string> = { status: "failed", why: "offline" };
    const sections = layout(ALL, kindsFor({ canSearch: false, offline: true, tabs }), answers({ messages: offlineAnswer }));
    expect(sections.map((s) => s.kind)).toEqual(["messages"]);
    expect(settled(sections)).toBe(true);
    expect(nothingFound(sections)).toBe(false);
    expect(WORDS.offline).toBe("You’re offline.");
  });
});

// On a phone the close button shows "Cancel": its name was "Close search" there too, so Voice Control's "Tap Cancel" found nothing.
describe("the close button's name", () => {
  it("is the word it shows on a phone, and Close search for a desktop's X", () => {
    expect(closeLabel(false)).toBe(WORDS.cancel);
    expect(closeLabel(true)).toBe(WORDS.close);
  });
});

describe("fold", () => {
  it("lowers case and takes accents off", () => {
    expect(fold("Café Ü")).toBe("cafe u");
  });
});

describe("the empty state over a phone's keyboard", () => {
  const LINE = 24;

  it("keeps the picture and its space where both fit, and before anything is measured", () => {
    expect(stateRoom(undefined, undefined, true)).toEqual({ art: true, top: 48 });
    expect(stateRoom(600, LINE, true)).toEqual({ art: true, top: 48 });
    expect(stateRoom(224, LINE, true)).toEqual({ art: true, top: 48 });
  });

  it("lets the picture go before the words are cut, then the space over them", () => {
    expect(stateRoom(223, LINE, true)).toEqual({ art: false, top: 48 });
    // the words over three lines, as at large text or in a longer language
    expect(stateRoom(224, 3 * LINE, true)).toEqual({ art: false, top: 48 });
    expect(stateRoom(80, LINE, true)).toEqual({ art: false, top: 16 });
  });

  it("draws no picture where the screen has none", () => {
    expect(stateRoom(600, LINE, false)).toEqual({ art: false, top: 48 });
  });
});
