// The pages a build with a backend draws (./noted), over the live source (../noted/live) on src/core's real chat store and the pretend
// Sylo (../noted/pretend): every note read before the pages are drawn, the pages worked out again on each kind of change to the notes and
// on nothing else, a read that stops part-way said, and the seam an article source turns the lead on through.

import { growth } from "@sylo/growth";
import { NOTE_SUBJECTS_MINOR, type NoteSubject, SOURCES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ChatStore } from "../../../core/chat/store";
import { LiveNoted } from "../noted/live";
import { type PretendNote, type PretendOptions, PretendSylo } from "../noted/pretend";
import type { NotedSource, NotedState } from "../noted/source";
import { YOU } from "../types";
import { countedPages, hiddenLines } from "./counted";
import { type AboutNote, derivePages, pageId } from "./derive";
import { derivedEntries } from "./derived";
import { ARTICLE_PARTS, NotedPages, notesRead, type PageArticles } from "./noted";
import { NO_PARTS } from "./source";
import { held } from "./view";

const AT = Date.UTC(2026, 9, 14, 9, 41, 0);
const MINUTE = 60_000;
/** The test timeout is only for a hang: a loaded runner must not be what trips it. */
const HANG_MS = 60_000;
const ANA: NoteSubject = { name: "Ana", kind: "person" };
const CASA: NoteSubject = { name: "Casa Lume", kind: "place" };
const LISBON: NoteSubject = { name: "Lisbon in May", kind: "event" };

const KEPT: readonly PretendNote[] = [
  { text: "Ana likes the back room at Casa Lume", ago: 5 * MINUTE, about: [ANA, CASA], by: "you" },
  { text: "Ana is your vegetarian friend", ago: 60 * MINUTE, about: [ANA] },
  { text: "Lisbon in May needs booking a month ahead", ago: 120 * MINUTE, about: [LISBON], by: "you" },
  { text: "Takes coffee black", ago: 180 * MINUTE },
];

/** A signed-in session's live source and the pages over it; nothing subscribed until `watch`. */
async function signedIn(options: Partial<PretendOptions> = {}) {
  const sylo = new PretendSylo({ now: () => Date.now(), notes: KEPT, minor: NOTE_SUBJECTS_MINOR, ...options });
  let ids = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
  let ops = 0;
  const live = new LiveNoted({ newId: () => `op-${++ops}`, handOver: async () => "shared" });
  live.link(chat);
  const pages = new NotedPages(live);
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  vi.setSystemTime(AT);
  sylo.latest?.open();
  const names = () =>
    pages
      .getState()
      .pages.filter((page) => page.id !== YOU)
      .map((page) => page.name);
  const lists = () => sylo.asked.filter((frame) => frame.type === "notes_list");
  return { sylo, chat, live, pages, names, lists, does: live.does };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

const settled = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

describe("reading every fact before the pages are drawn", () => {
  test("holds the pages on their bones while older facts are read, a page of the list at a time, then draws them all", async () => {
    // the only note naming Lisbon is the oldest: drawn from the first page alone, the globe would lack it
    const notes = [
      ...Array.from({ length: 11 }, (_, i) => ({ text: `Ana is your friend ${i}`, ago: (i + 1) * MINUTE, about: [ANA] })),
      { text: "Lisbon in May needs booking a month ahead", ago: 600 * MINUTE, about: [LISBON], by: "you" as const },
    ];
    const t = await signedIn({ notes, page: 5 });
    // the list on screen alone reads its first page, and no more
    const unlist = t.live.subscribe(() => undefined);
    await settled();
    expect(t.live.getState()).toMatchObject({ more: true });
    expect(t.lists()).toHaveLength(1);
    const seen: boolean[] = [];
    const unwatch = t.pages.subscribe(() => seen.push(t.pages.getState().loading));
    const shown = () => JSON.stringify([seen, t.live.getState().status]);
    expect(t.pages.getState().loading).toBe(true);
    await settled();
    expect(t.lists()).toHaveLength(3);
    expect(t.pages.getState()).toMatchObject({ loading: false });
    expect(t.pages.getState().partial).toBeUndefined();
    expect(t.names()).toEqual(["Ana", "Lisbon in May"]);
    // bones all the way until the last page was in: never a globe of the newest notes alone
    expect(seen.indexOf(false), shown()).toBeGreaterThan(seen.lastIndexOf(true));
    expect(seen.lastIndexOf(true), shown()).toBeGreaterThan(0);
    unwatch();
    unlist();
  });

  test("a page of older facts turned down: the facts held are drawn, said as part of all, and the rest asked a minute later", async () => {
    const notes = Array.from({ length: 12 }, (_, i) => ({
      text: `${i < 10 ? "Ana is your friend" : "Casa Lume is your place"} ${i}`,
      ago: (i + 1) * MINUTE,
      about: [i < 10 ? ANA : CASA],
    }));
    const t = await signedIn({ notes, page: 5 });
    let lists = 0;
    t.sylo.refuse = (frame) => (frame.type === "notes_list" && ++lists >= 2 ? "busy" : undefined);
    const unwatch = t.pages.subscribe(() => undefined);
    await settled();
    // asked once, turned down, and not asked again at once
    expect(t.lists()).toHaveLength(2);
    expect(t.live.getState()).toMatchObject({ status: "ready", readingAll: true, moreHeld: true });
    expect(t.pages.getState()).toMatchObject({ loading: false, partial: { read: 5, total: 12 } });
    expect(t.names()).toEqual(["Ana"]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.lists()).toHaveLength(2);
    // a minute on, your Sylo takes it: the rest come in, and the globe drawn already grows, never back to its bones
    const drawn = t.pages.getState().pages;
    const seen: boolean[] = [];
    const unseen = t.pages.subscribe(() => seen.push(t.pages.getState().loading));
    t.sylo.refuse = undefined;
    t.sylo.hold = true;
    await vi.advanceTimersByTimeAsync(31_000);
    // the next page on its way: the same notes, so the same pages, and no bones
    expect(t.lists()).toHaveLength(3);
    expect(t.pages.getState().loading).toBe(false);
    expect(t.pages.getState().pages).toBe(drawn);
    t.sylo.hold = false;
    t.sylo.release();
    await settled();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((loading) => !loading)).toBe(true);
    unseen();
    expect(t.lists()).toHaveLength(4);
    expect(t.pages.getState()).toMatchObject({ loading: false });
    expect(t.pages.getState().partial).toBeUndefined();
    expect(t.names()).toEqual(["Ana", "Casa Lume"]);
    unwatch();
  });

  test("a first read that can't be done draws no pages and no bones: the list says why", async () => {
    const t = await signedIn();
    t.sylo.refuse = (frame) => (frame.type === "notes_list" ? "busy" : undefined);
    const unwatch = t.pages.subscribe(() => undefined);
    await settled();
    expect(t.live.getState().status).toBe("busy");
    expect(t.pages.getState()).toMatchObject({ loading: false });
    expect(t.pages.getState().partial).toBeUndefined();
    expect(t.names()).toEqual([]);
    unwatch();
  });

  test("the bones only while a read can go on, and never for a list that is whole", () => {
    const lines = [{ id: "1", text: "x", at: 1, by: "sylo" as const }];
    expect(notesRead({ status: "loading", lines: [], more: false })).toEqual({ loading: true });
    expect(notesRead({ status: "ready", lines, more: false })).toEqual({ loading: false });
    for (const status of ["ready", "loadingMore", "checking", "loading"] as const) expect(notesRead({ status, lines, more: true })).toEqual({ loading: true });
    for (const status of ["offline", "unreachable", "busy", "locked"] as const)
      expect(notesRead({ status, lines, more: true, total: 9 })).toEqual({ loading: false, partial: { read: 1, total: 9 } });
    // an older Sylo, or one never reached: no bones, and no pages (the list says why)
    expect(notesRead({ status: "unavailable", lines: [], more: false })).toEqual({ loading: false });
    expect(notesRead({ status: "unreachable", lines: [], more: false })).toEqual({ loading: false });
  });
});

describe("the pages over a list held still (review)", () => {
  /** A list whose state the test sets: nothing read, nothing sent. */
  function held(first: NotedState) {
    let state = first;
    const source = { subscribe: () => () => undefined, getState: () => state } as unknown as NotedSource;
    return { pages: new NotedPages(source, { now: () => AT }), set: (next: NotedState) => (state = next) };
  }
  const ana = [{ id: "1", text: "Ana is your vegetarian friend", at: AT, by: "sylo" as const, about: [ANA] }];

  test("the same facts, read on or stopped part-way: only the bones or the partial line change, never the pages", () => {
    const t = held({ status: "ready", lines: ana, more: true });
    const reading = t.pages.getState();
    expect(reading.loading).toBe(true);
    t.set({ status: "busy", lines: ana, more: true, total: 9 });
    const stopped = t.pages.getState();
    expect(stopped).toMatchObject({ loading: false, partial: { read: 1, total: 9 } });
    expect(stopped.pages).toBe(reading.pages);
  });

  test("a session let go and another read: bones again, never the last session's grown globe", () => {
    const t = held({ status: "ready", lines: ana, more: false });
    expect(t.pages.getState().loading).toBe(false);
    // signed out: the list holds nothing
    t.set({ status: "loading", lines: [], more: false });
    expect(t.pages.getState().loading).toBe(true);
    // another account's first page, with older notes still to read: its bones, not a globe of the first page alone
    t.set({ status: "ready", lines: [{ id: "9", text: "Rui is your neighbour", at: AT, by: "sylo", about: [{ name: "Rui", kind: "person" }] }], more: true });
    expect(t.pages.getState()).toMatchObject({ loading: true });
    expect(t.pages.getState().partial).toBeUndefined();
  });
});

describe("working the pages out again", () => {
  /** Watches the pages, and counts how many times a new list of them was handed out. */
  async function watched() {
    const t = await signedIn();
    t.pages.subscribe(() => undefined);
    await settled();
    let last = t.pages.getState().pages;
    let worked = 0;
    const changed = () => {
      const now = t.pages.getState().pages;
      if (now !== last) worked += 1;
      last = now;
      return worked;
    };
    return { ...t, changed };
  }

  test("not on a read of the same facts, nor as time passes, nor while a change is only on its way", async () => {
    const t = await watched();
    const before = t.pages.getState();
    expect(t.pages.getState()).toBe(before);
    // a month on, by the clock alone
    vi.setSystemTime(AT + 30 * 24 * 60 * MINUTE);
    expect(t.pages.getState()).toBe(before);
    t.sylo.hold = true;
    const line = t.live.getState().lines.find((each) => each.text === "Ana is your vegetarian friend");
    if (line === undefined) throw new Error("no line");
    t.does.forget(line);
    // the row is forgetting: the notes are as they were, so the pages are the same list
    expect(t.live.getState().doing?.get(line.id)).toEqual({ kind: "forgetting" });
    expect(t.pages.getState().pages).toBe(before.pages);
    expect(t.changed()).toBe(0);
  });

  test("on a fact your Sylo adds, naming a new subject", async () => {
    const t = await watched();
    t.sylo.syloNotes("Rui is your neighbour and moved to Porto", undefined, {}, [{ name: "Rui", kind: "person" }]);
    expect(t.changed()).toBe(1);
    expect(t.names()).toContain("Rui");
  });

  test("on a fact forgotten, a page forgotten, and a put-back", async () => {
    const t = await watched();
    const line = t.live.getState().lines.find((each) => each.text === "Ana is your vegetarian friend");
    if (line === undefined) throw new Error("no line");
    t.does.forget(line);
    expect(t.changed()).toBe(1);
    const ana = t.pages.getState().pages.find((page) => page.name === "Ana");
    expect(ana?.lines).toHaveLength(1);
    // forgetting Ana's page takes the note she shares with Casa Lume: both pages go
    const ids = new Set(ana?.lines.map((each) => each.id));
    t.does.forgetMany(t.live.getState().lines.filter((each) => ids.has(each.id)));
    expect(t.changed()).toBe(2);
    expect(t.names()).toEqual(["Lisbon in May"]);
    t.does.putBack();
    await settled();
    expect(t.changed()).toBeGreaterThanOrEqual(3);
    expect(t.names().sort()).toEqual(["Ana", "Casa Lume", "Lisbon in May"]);
  });

  test("on your Sylo's own correction or forgetting, from Chat", async () => {
    const t = await watched();
    const lisbon = t.sylo.notes.find((note) => note.text.startsWith("Lisbon"));
    if (lisbon === undefined) throw new Error("no fact");
    t.sylo.syloForgets(lisbon.note);
    expect(t.changed()).toBe(1);
    expect(t.names()).not.toContain("Lisbon in May");
  });
});

describe("a page's id", () => {
  test("is the same for the same subject however it is spelled, and stays across a read again and a reload", async () => {
    const one = derivedEntries([{ id: "1", text: "Ana is your friend", at: AT, about: [ANA] }], AT)[1]?.id;
    const two = derivedEntries([{ id: "9", text: "ＡＮＡ is your friend", at: AT - MINUTE, about: [{ name: "ＡＮＡ", kind: "person" }] }], AT)[1]?.id;
    expect(one).toBe(pageId("ana"));
    expect(two).toBe(one);
    // a name that compares otherwise is another subject: renamed, it is another page
    expect(derivedEntries([{ id: "1", text: "Ana Silva is your friend", at: AT, about: [{ name: "Ana Silva", kind: "person" }] }], AT)[1]?.id).not.toBe(one);
  });
});

describe("the seam for articles", () => {
  /** The list alone, as a source with nothing to do. */
  const listOf = (notes: AboutNote[]): NotedSource => {
    const state: NotedState = { status: "ready", lines: notes.map((note) => ({ ...note, by: note.by ?? ("sylo" as const) })), more: false };
    return { subscribe: () => () => undefined, getState: () => state, loadMore: () => undefined, refresh: () => Promise.resolve() };
  };
  const notes: AboutNote[] = [{ id: "1", text: "Ana is your vegetarian friend", at: AT, about: [ANA] }];

  test("without articles: no part at all, and no lead on any page", () => {
    const pages = new NotedPages(listOf(notes));
    expect(pages.has).toEqual(NO_PARTS);
    expect(pages.getState().pages.every((page) => page.lead === undefined)).toBe(true);
  });

  test("with articles: the parts an article makes true are on, and only a page whose subject has an article carries one", () => {
    const listeners = new Set<() => void>();
    let words = "[link knows]: <place/casa-lume [^n1]>\n\nAna is your oldest friend.[^n1] She likes [[place/casa-lume|Casa Lume]].";
    const read = () => ({
      store: "store-a",
      page: "AAECAwQFBgcICQoLDA0ODw",
      address: "person/ana",
      title: "Ana",
      article: words,
      version: 2,
      by: "you" as const,
      at: AT - MINUTE,
      pins: 1,
      conflicts: 0,
    });
    let held = read();
    const articles: PageArticles = {
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      written: (key) => (key === "ana" ? held : undefined),
      keyOf: (address) => (address === "place/casa-lume" ? "casa lume" : address === "person/ana" ? "ana" : undefined),
    };
    const pages = new NotedPages(
      listOf([
        ...notes,
        { id: "2", text: "Casa Lume is your place, and Ana likes the back room", at: AT, about: [ANA, CASA], by: "you" as const, relation: "knows" as const },
      ]),
      { articles },
    );
    expect(pages.has).toEqual(ARTICLE_PARTS);
    expect(ARTICLE_PARTS).toEqual({ ...NO_PARTS, lead: true, infobox: true, relationLabels: true, citations: true });
    pages.subscribe(() => undefined);
    const ana = () => pages.getState().pages.find((page) => page.name === "Ana");
    const casa = () => pages.getState().pages.find((page) => page.name === "Casa Lume");
    expect(ana()?.lead).toEqual([{ text: "Ana is your oldest friend." }, { text: "She likes Casa Lume.", links: [{ phrase: "Casa Lume", page: casa()?.id }] }]);
    expect(ana()?.article?.read).toBe(held);
    expect(ana()?.updatedAt).toBe(AT - MINUTE);
    // the label its own row gives the connection, and none borrowed for the other way round
    // (the fact states a relation for its main subject, Ana, so she links the person's page; Casa Lume, named in the same fact, is no tie of the person's by its words)
    expect(ana()?.links).toEqual([{ to: casa()?.id, label: "Knows" }, { to: YOU }]);
    expect(casa()?.links).toEqual([{ to: ana()?.id }]);
    // a page whose subject has no article, and yours, carry none of it
    for (const page of [casa(), pages.getState().pages.find((each) => each.id === YOU)]) {
      expect(page?.article).toBeUndefined();
      expect(page?.lead).toBeUndefined();
      expect(page?.updatedAt).toBeUndefined();
    }
    // an article that changes works the pages out again
    words = "Ana moved to Porto.[^n1]";
    held = read();
    for (const listener of listeners) listener();
    expect(ana()?.lead).toEqual([{ text: "Ana moved to Porto." }]);
    expect(ana()?.links).toEqual([{ to: casa()?.id }, { to: YOU }]);
  });
});

describe("how long working the pages out takes", () => {
  // A wall-clock bound on one run measures the runner's load, not the work. 200 facts ten times over and 2,000 do the same total work if the
  // cost is the facts' own, so the ratio of their times is what is bounded: about 1 then, and about 10 for work that compares every fact with every other.
  test(
    "2,000 facts naming three subjects each, over 700 subjects, cost what the facts do, not their pairs",
    () => {
      const kinds = ["person", "place", "event", "project", "org"] as const;
      const notesOf = (count: number): AboutNote[] =>
        Array.from({ length: count }, (_, i) => ({
          id: String(i + 1),
          text: `Fact ${i}`,
          at: AT - i * 37 * MINUTE,
          about: [0, 1, 2].map((k) => ({ name: `Subject ${(i * 3 + k * 7) % 700}`, kind: kinds[(i + k) % kinds.length] as (typeof kinds)[number] })),
        }));
      expect(derivePages(notesOf(2000), AT).pages.length).toBe(700);
      const { small, large, ratio } = growth((count) => {
        const notes = notesOf(count);
        return () => void derivedEntries(notes, AT);
      }, 200);
      expect(ratio, `200 facts ten times over took ${small} ms, 2,000 took ${large} ms`).toBeLessThan(4);
    },
    HANG_MS,
  );
});

describe("sensitive and faded facts on a page", () => {
  test("a faded fact makes no page and fills none, and a sensitive one is marked on its line and left out of the preview", async () => {
    const t = await signedIn({
      minor: SOURCES_MINOR,
      notes: [
        { text: "Ana takes lithium every morning", ago: MINUTE, about: [ANA], sensitive: true },
        { text: "Ana is your friend and plays the cello", ago: 2 * MINUTE, about: [ANA] },
        { text: "Dusk is a favourite song", ago: 3 * MINUTE, about: [LISBON], faded: true },
      ],
    });
    const unlist = t.live.subscribe(() => undefined);
    const unpages = t.pages.subscribe(() => undefined);
    await settled();
    const pages = t.pages.getState().pages;
    unpages();
    unlist();
    expect(pages.find((page) => page.name === "Lisbon in May")).toBeUndefined();
    const ana = pages.find((page) => page.name === "Ana");
    expect(ana?.lines.map((line) => [line.text, line.sensitive])).toEqual([
      ["Ana takes lithium every morning", true],
      ["Ana is your friend and plays the cello", undefined],
    ]);
    expect(ana?.preview).toBe("Ana is your friend and plays the cello");
  });
});

describe("a page of hidden facts only, on the live source", () => {
  test("the pages carry no sensitive mark, the notes do, and the page that counts is the one with a visible fact", async () => {
    const PEPPER: NoteSubject = { name: "Pepper", kind: "pet" };
    const notes: readonly PretendNote[] = [
      { text: "Ana is your friend", ago: 5 * MINUTE, about: [ANA] },
      { text: "Dalia adopted a grey cat named Pepper from the shelter", ago: 10 * MINUTE, about: [PEPPER], by: "you", sensitive: true },
    ];
    const t = await signedIn({ notes, minor: SOURCES_MINOR });
    const unwatch = t.pages.subscribe(() => undefined);
    await settled();
    // what usePages hands a screen: the live source's pages say nothing of a line being sensitive (its `has.sensitive` is off) ...
    const drawn = held(t.pages.getState().pages, t.pages.has);
    expect(drawn.map((page) => page.name)).toContain("Pepper");
    expect(drawn.flatMap((page) => page.lines).some((line) => line.sensitive !== undefined)).toBe(false);
    // ... so the page of a hidden fact is told from the notes, which do
    const lines = t.live.getState().lines;
    expect(lines.filter((line) => line.sensitive === true)).toHaveLength(1);
    expect(countedPages(drawn, hiddenLines(lines)).map((page) => page.name)).not.toContain("Pepper");
    expect(countedPages(drawn, hiddenLines(lines)).map((page) => page.name)).toContain("Ana");
    unwatch();
  });
});
