// What Mepedia keeps for its next launch (./cached, ./cached-noted, ./cached-articles): restored before anything is read, never over what came
// first, a bad shape dropped, nothing that is only a wait or a sample written over a kept value, and within the lane's 2 MB.
import { type ListedPage, PAGE_RECEIPTS_MINOR } from "@sylo/protocol/client/frames";
import type { PageRead, PagesView } from "@sylo/protocol/client/pages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, readCached, WRITE_AFTER_MS, writeCached } from "../../core/cache/cache";
import { type CacheSealer, type CacheShelf, SealedCache } from "../../core/cache/sealed-cache";
import { ChatStore, type PageEvent } from "../../core/chat/store";
import {
  BUDGET,
  isKeptList,
  isKeptNotes,
  isKeptPages,
  isKeptPictures,
  keepPictures,
  keptList,
  keptNotes,
  keptPages,
  keptPictures,
  LIST_SLOT,
  NOTES_SLOT,
  PAGES_SLOT,
  PICTURES_SLOT,
  pickPictures,
  sizeOf,
} from "./cached";
import { KeptArticles } from "./cached-articles";
import { KeptNoted } from "./cached-noted";
import { READ_GRACE_MS } from "./noted/live";
import { type PretendNote, PretendSylo } from "./noted/pretend";
import type { NotedLine } from "./noted/source";
import { ArticlePages } from "./pages/articles";
import { pageId } from "./pages/derive";
import { NotedPages } from "./pages/noted";
import { type PretendPage, PretendPages } from "./pages/pretend-pages";
import { linkPictures, usePictures } from "./pictures";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("react-native-mmkv", () => ({
  createMMKV: () => {
    throw new Error("no device in a test");
  },
}));

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);
const MINUTE = 60_000;

function memoryShelf(): CacheShelf {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => bytes.set(key, value),
    getText: (key) => texts.get(key),
    setText: (key, value) => texts.set(key, value),
    remove: (key) => {
      bytes.delete(key);
      texts.delete(key);
    },
    clear: () => {
      bytes.clear();
      texts.clear();
    },
  };
}

/** Stands in for the device's seal: the shelf would hold envelopes, here the plain bytes, which is all these tests read. */
const sealer: CacheSealer = { owner: "a.d1", seal: (_slot, plaintext) => plaintext, open: (_slot, envelope) => envelope };

/** Puts `value` in `slot` of a shelf, the way an earlier launch left it. */
function leftBehind(shelf: CacheShelf, slot: string, value: unknown): void {
  new SealedCache(shelf, sealer).write(slot, value);
}

const note = (id: string, text: string, ago: number, rest: Partial<NotedLine> = {}): NotedLine => ({ id, text, at: AT - ago, by: "sylo", ...rest });

const KEPT_LINES: NotedLine[] = [
  note("4", "Prefers the aisle seat on long flights", 20 * MINUTE, { topic: "Travel" }),
  note("3", "Allergic to penicillin", 3 * 60 * MINUTE, { by: "you", topic: "Health" }),
  note("2", "Ana’s birthday is 12 May", 9 * 24 * 60 * MINUTE, { about: [{ name: "Ana", kind: "person" }] }),
  note("1", "Lives in Lisbon", 10 * 24 * 60 * MINUTE),
];

const LIVE_NOTES: PretendNote[] = [
  { text: "Prefers the aisle seat on long flights", ago: 20 * MINUTE, topic: "Travel" },
  { text: "Allergic to penicillin", by: "you", ago: 3 * 60 * MINUTE, topic: "Health" },
  { text: "Ana’s birthday is 12 May", ago: 9 * 24 * 60 * MINUTE },
  { text: "Lives in Lisbon", ago: 10 * 24 * 60 * MINUTE },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  closeCache({ wipe: true });
  vi.useRealTimers();
});

/** A session with the notes linked and watched, the connection open or not. */
async function session(options: { notes?: PretendNote[]; open?: boolean } = {}) {
  const sylo = new PretendSylo({ now: () => Date.now(), notes: options.notes ?? LIVE_NOTES });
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
  const noted = new KeptNoted({ newId: () => `op-${++ops}`, handOver: () => Promise.resolve("dismissed") });
  noted.link(chat);
  const seen: unknown[] = [];
  noted.subscribe(() => seen.push(noted.getState()));
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  vi.setSystemTime(AT);
  if (options.open !== false) sylo.latest?.open();
  return { sylo, chat, noted, seen, texts: () => noted.getState().lines.map((each) => each.text) };
}

describe("the notes", () => {
  it("draws the kept notes before anything is read, as a list that is checking", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    openCache(sealer, shelf);
    const t = await session({ open: false });
    expect(t.noted.getState()).toMatchObject({ status: "loading", more: false, total: 4 });
    expect(t.texts()).toEqual(KEPT_LINES.map((each) => each.text));
    // nothing could be changed with these lines: they were not read, so a change would name a line this session doesn't hold
    expect(t.sylo.asked.filter((frame) => frame.type === "notes_list")).toHaveLength(0);
  });

  it("an act on a kept line is kept, shown as on its way, and sent for the live line once the list is read", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    openCache(sealer, shelf);
    const t = await session({ open: false });
    const kept = t.noted.getState().lines.find((each) => each.text === "Allergic to penicillin");
    if (kept === undefined) throw new Error("no kept line");
    // the connection is not open, and the lines shown are the kept ones: asked now, it waits
    t.noted.does.forget(kept);
    expect(t.noted.getState().doing?.get("3")).toMatchObject({ kind: "forgetting" });
    expect(t.sylo.asked.filter((frame) => frame.type === "notes_remove")).toHaveLength(0);
    t.sylo.latest?.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sylo.asked.filter((frame) => frame.type === "notes_remove")).toHaveLength(1);
    expect(t.texts()).not.toContain("Allergic to penicillin");
    expect(t.noted.getState().doing?.size).toBe(0);
  });

  it("an act on a kept line whose words the live list reads otherwise is not sent", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    openCache(sealer, shelf);
    const t = await session({
      open: false,
      notes: LIVE_NOTES.map((each) => (each.text === "Allergic to penicillin" ? { ...each, text: "Allergic to latex" } : each)),
    });
    const kept = t.noted.getState().lines.find((each) => each.text === "Allergic to penicillin");
    if (kept === undefined) throw new Error("no kept line");
    t.noted.does.forget(kept);
    t.sylo.latest?.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sylo.asked.filter((frame) => frame.type === "notes_remove")).toHaveLength(0);
    expect(t.texts()).toContain("Allergic to latex");
  });

  it("makes the pages out of them at once, with no bones", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    openCache(sealer, shelf);
    const t = await session({ open: false });
    const pages = new NotedPages(t.noted, {});
    const state = pages.getState();
    expect(state.loading).toBe(false);
    expect(state.pages.map((page) => page.name)).toContain("Ana");
  });

  it("is told when the cache opens after a screen is already looking", async () => {
    const t = await session({ open: false });
    expect(t.noted.getState().lines).toHaveLength(0);
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    const before = t.seen.length;
    openCache(sealer, shelf);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.seen.length).toBeGreaterThan(before);
    expect(t.texts()).toHaveLength(4);
  });

  it("gives way to the live list the moment it is whole, with the same lines in the same order", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    openCache(sealer, shelf);
    const t = await session({ open: false });
    const kept = t.texts();
    t.sylo.latest?.open();
    await vi.advanceTimersByTimeAsync(0);
    const state = t.noted.getState();
    expect(state.status).toBe("ready");
    expect(t.texts()).toEqual(kept);
    // and it is the live list's: it can be changed now
    expect(state.lines.every((line) => t.noted.does.forget !== undefined && line.id !== "")).toBe(true);
    expect(t.noted.getState()).toBe(state);
  });

  it("restores nothing when the live list came first", async () => {
    const t = await session();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.noted.getState().status).toBe("ready");
    const live = t.noted.getState();
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes([note("9", "An older launch's note", MINUTE)], 1));
    openCache(sealer, shelf);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.noted.getState()).toBe(live);
    expect(t.texts()).not.toContain("An older launch's note");
  });

  it("drops a kept value of the wrong shape and draws the wait", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, { v: 1, lines: [{ id: 7, text: "no" }], truncated: false, bare: false });
    openCache(sealer, shelf);
    const t = await session({ open: false });
    expect(t.noted.getState()).toMatchObject({ status: "loading", lines: [] });
    expect(readCached(NOTES_SLOT, isKeptNotes)).toBeUndefined();
    // another version's value is dropped just the same
    leftBehind(shelf, NOTES_SLOT, { ...keptNotes(KEPT_LINES, 4), v: 2 });
    expect(readCached(NOTES_SLOT, isKeptNotes)).toBeUndefined();
  });

  it("keeps the live list once it is whole, and a later launch draws it", async () => {
    const shelf = memoryShelf();
    openCache(sealer, shelf);
    const t = await session();
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    const kept = readCached(NOTES_SLOT, isKeptNotes);
    expect(kept?.lines.map((each) => each.text)).toEqual(t.texts());
    expect(kept).toMatchObject({ total: 4, truncated: false });
    // a second launch, on the same shelf
    closeCache({ wipe: false });
    openCache(sealer, shelf);
    const next = await session({ open: false });
    expect(next.texts()).toEqual(t.texts());
  });

  it("writes nothing over a kept list while the live one is only a wait", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    openCache(sealer, shelf);
    const t = await session({ open: false });
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS + WRITE_AFTER_MS + 50);
    expect(t.noted.getState().status).toBe("unreachable");
    expect(t.texts()).toHaveLength(4);
    expect(readCached(NOTES_SLOT, isKeptNotes)?.lines).toHaveLength(4);
  });

  it("writes nothing empty, and drops the kept list when your Sylo itself says it is whole and empty", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    openCache(sealer, shelf);
    const t = await session({ notes: [] });
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(t.noted.getState()).toMatchObject({ status: "ready", lines: [] });
    expect(readCached(NOTES_SLOT, isKeptNotes)).toBeUndefined();
    closeCache({ wipe: false });
    openCache(sealer, shelf);
    const next = await session({ open: false, notes: [] });
    expect(next.texts()).toEqual([]);
  });

  it("reads the older notes in while the kept ones are drawn, and hands over when all are in", async () => {
    const many: PretendNote[] = Array.from({ length: 120 }, (_, i) => ({ text: `Note number ${i}`, ago: (i + 1) * MINUTE }));
    const shelf = memoryShelf();
    leftBehind(
      shelf,
      NOTES_SLOT,
      keptNotes(
        many.map((each, i) => note(String(120 - i), each.text, (i + 1) * MINUTE)),
        120,
      ),
    );
    openCache(sealer, shelf);
    const t = await session({ notes: many, open: false });
    t.sylo.latest?.open();
    await vi.advanceTimersByTimeAsync(0);
    // the first fifty are in and the live list says there are more; the kept hundred and twenty are still what is drawn
    expect(t.noted.getState().lines.length).toBeGreaterThanOrEqual(120);
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.noted.getState()).toMatchObject({ status: "ready", more: false });
    expect(t.noted.getState().lines).toHaveLength(120);
    // fifty to a page: the list, then two pages more
    expect(t.sylo.asked.filter((frame) => frame.type === "notes_list")).toHaveLength(3);
  });

  it("lets go of what was kept at a sign-out, and writes nothing after it", async () => {
    const shelf = memoryShelf();
    leftBehind(shelf, NOTES_SLOT, keptNotes(KEPT_LINES, 4));
    openCache(sealer, shelf);
    const t = await session({ open: false });
    expect(t.texts()).toHaveLength(4);
    t.noted.unlink();
    expect(t.noted.getState().lines).toEqual([]);
    closeCache({ wipe: true });
    openCache({ ...sealer, owner: "b.d2" }, shelf);
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(readCached(NOTES_SLOT, isKeptNotes)).toBeUndefined();
  });

  it("keeps and restores nothing while the cache is closed (the sample-data build never opens it)", async () => {
    const t = await session();
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(t.noted.getState().status).toBe("ready");
    const shelf = memoryShelf();
    openCache(sealer, shelf);
    // nothing was written before the cache opened, and what the live list holds is not written back after it
    expect(readCached(NOTES_SLOT, isKeptNotes)).toBeUndefined();
  });
});

describe("the budget", () => {
  const long = (i: number): NotedLine =>
    note(String(i), `A fact about the person, number ${i}, in a sentence of the usual length for one`, i * MINUTE, {
      about: [{ name: "Ana", kind: "person" }],
      sources: [{ source: "AAECAwQFBgcICQoLDA0ODw", quote: "x".repeat(400) }],
    });

  it("keeps every note whole when they fit", () => {
    const lines = Array.from({ length: 200 }, (_, i) => long(i));
    const kept = keptNotes(lines, 200);
    expect(kept).toMatchObject({ truncated: false, bare: false });
    expect(kept.lines).toHaveLength(200);
    expect(sizeOf(kept)).toBeLessThanOrEqual(BUDGET.notes);
  });

  it("never keeps the quotes of a sensitive note, whole or not", () => {
    const sourced = { sources: [{ source: "AAECAwQFBgcICQoLDA0ODw", quote: "Allergic to penicillin since 2009" }] };
    const kept = keptNotes(
      [note("1", "Allergic to penicillin", MINUTE, { sensitive: true, ...sourced }), note("2", "Lives in Lisbon", 2 * MINUTE, sourced)],
      2,
    );
    expect(kept.bare).toBe(false);
    expect(kept.lines[0]?.sources).toEqual([{ source: "AAECAwQFBgcICQoLDA0ODw" }]);
    expect(kept.lines[1]?.sources?.[0]?.quote).toBe("Allergic to penicillin since 2009");
  });

  it("leaves the quotes out first, then the oldest notes, and never goes over", () => {
    const lines = Array.from({ length: 2000 }, (_, i) => long(i));
    const bare = keptNotes(lines, 2000, 700_000);
    expect(sizeOf(bare)).toBeLessThanOrEqual(700_000);
    expect(bare.bare).toBe(true);
    expect(bare.lines[0]?.sources).toEqual([{ source: "AAECAwQFBgcICQoLDA0ODw" }]);
    const tight = keptNotes(lines, 2000, 100_000);
    expect(tight.truncated).toBe(true);
    expect(sizeOf(tight)).toBeLessThanOrEqual(100_000);
    expect(tight.lines.length).toBeGreaterThan(0);
    // the newest are the ones kept
    expect(tight.lines.map((each) => each.id)).toEqual(lines.slice(0, tight.lines.length).map((each) => each.id));
  });

  it("holds the whole of Mepedia under 2 MB at the slots' limits", () => {
    expect(BUDGET.notes + BUDGET.list + BUDGET.pages + BUDGET.pictures).toBeLessThanOrEqual(2 * 1024 * 1024);
    const pages: ListedPage[] = Array.from({ length: 2000 }, (_, i) => ({
      page: `AAECAwQFBgcICQoL${String(i).padStart(6, "0")}`,
      address: `person/ana-${i}`,
      title: `Ana ${i}`,
      version: 3,
      by: "sylo",
      at: 1000 - i,
      size: 900,
    }));
    expect(sizeOf(keptList("store", pages, 2000))).toBeLessThanOrEqual(BUDGET.list);
    const reads = new Map<string, PageRead>(
      pages.map((p) => [
        p.page,
        {
          store: "store",
          page: p.page,
          address: p.address,
          title: p.title,
          article: "Ana is kind. ".repeat(300),
          version: 3,
          by: "sylo",
          at: p.at,
          pins: 0,
          conflicts: 0,
        },
      ]),
    );
    const kept = keptPages(
      "store",
      pages.map((p) => p.page),
      (page) => reads.get(page),
      BUDGET.pages,
    );
    expect(sizeOf(kept)).toBeLessThanOrEqual(BUDGET.pages);
    expect(kept.reads.length).toBeGreaterThan(10);
    // an article past the per-page limit is left out whole rather than cut
    const huge: PageRead = { ...[...reads.values()][0]!, article: "y".repeat(BUDGET.article + 1) };
    expect(keptPages("store", [huge.page], () => huge).reads).toEqual([]);
  });

  it("keeps the person's and Sylo's pictures first and the rest as they fit", () => {
    const uri = (n: number) => `data:image/jpeg;base64,${"A".repeat(n)}`;
    const held = { a: uri(60_000), you: uri(60_000), b: uri(60_000), sylo: uri(60_000), c: uri(60_000) };
    const kept = keptPictures(held, { you: 2, sylo: 1, a: 4, b: 5, c: 6 }, 200_000);
    expect(Object.keys(kept.held)).toEqual(["you", "sylo", "a"]);
    expect(kept.versions).toEqual({ you: 2, sylo: 1, a: 4 });
    expect(sizeOf(kept)).toBeLessThanOrEqual(200_000);
  });
});

describe("the shapes", () => {
  it("reads back only what it kept", () => {
    expect(isKeptNotes(keptNotes(KEPT_LINES, 4))).toBe(true);
    expect(isKeptNotes({ v: 1, lines: [{ id: "1", text: "x", at: 1, by: "robot" }], truncated: false, bare: false })).toBe(false);
    expect(isKeptNotes({ v: 1, lines: [{ id: "1", text: "x", at: 1, by: "you", about: [{ name: "Ana" }] }], truncated: false, bare: false })).toBe(false);
    expect(isKeptNotes(null)).toBe(false);
    expect(isKeptList({ v: 1, store: "s", pages: [{ page: "p" }] })).toBe(false);
    expect(isKeptList({ v: 1, store: "s", pages: [] })).toBe(true);
    expect(isKeptPages({ v: 1, store: "s", reads: [{ page: "p" }] })).toBe(false);
    expect(isKeptPictures({ v: 1, held: { you: "https://example.com/a.jpg" }, versions: {} })).toBe(false);
    expect(isKeptPictures({ v: 1, held: { you: "data:image/jpeg;base64,AAAA" }, versions: { you: 1 } })).toBe(true);
  });
});

describe("the pages your Sylo keeps", () => {
  const ANA = "AAECAwQFBgcICQoLDA0ODw";
  const BEN = "AAECAwQFBgcICQoLDA0ODx";
  const listed = (page: string, title: string, version: number, at: number): ListedPage => ({
    page,
    address: `person/${title.toLowerCase()}`,
    title,
    version,
    by: "sylo",
    at,
    size: 40,
  });
  const read = (page: string, title: string, version: number, article = `${title} is kind.`, store = "store-a"): PageRead => ({
    store,
    page,
    address: `person/${title.toLowerCase()}`,
    title,
    article,
    version,
    by: "sylo",
    at: 1000,
    pins: 0,
    conflicts: 0,
  });

  /** A chat that holds `view`, records what it is asked, and tells what a test hands it. */
  function chatWith(view: Partial<PagesView> = {}) {
    const asked: unknown[] = [];
    let hear: ((event: PageEvent) => void) | undefined;
    const held: { view: PagesView } = {
      view: { status: "offline", store: undefined, pages: [], more: false, loadingMore: false, count: undefined, ops: new Map(), ...view },
    };
    const chat = {
      get pages() {
        return held.view;
      },
      listPages: () => asked.push("list"),
      morePages: () => asked.push("more"),
      forgetPages: () => asked.push("forget"),
      getPage: (requestId: string, which: unknown) => asked.push(["get", requestId, which]),
      editPage: () => true,
      removePage: () => true,
      setPageImportance: () => true,
      onPages: (listener: (event: PageEvent) => void) => {
        hear = listener;
        return () => {
          hear = undefined;
        };
      },
      subscribe: () => () => undefined,
      getSnapshot: () => ({ isOpen: true, status: { kind: "connecting" as const, attempt: 1 } }),
    };
    return {
      chat,
      asked,
      /** The list as the chat holds it now, and the event that says it moved. */
      tell: (next: Partial<PagesView>) => {
        held.view = { ...held.view, ...next };
        hear?.({ kind: "pages" });
      },
      hear: (event: PageEvent) => hear?.(event),
      gets: () => asked.filter((each) => Array.isArray(each) && each[0] === "get").map((each) => (each as [string, string, { page: string }])[2].page),
    };
  }

  function articles() {
    let next = 0;
    const pages = new KeptArticles({ newId: () => `id-${++next}` });
    const states: unknown[] = [];
    pages.subscribe(() => states.push(pages.getState()));
    return { pages, states };
  }

  function leave(shelf: CacheShelf, options: { store?: string; reads?: PageRead[]; pages?: ListedPage[] } = {}) {
    const store = options.store ?? "store-a";
    leftBehind(shelf, LIST_SLOT, keptList(store, options.pages ?? [listed(ANA, "Ana", 2, 2000), listed(BEN, "Ben", 1, 1000)], 2));
    leftBehind(
      shelf,
      PAGES_SLOT,
      keptPages(store, [ANA, BEN], (page) => (options.reads ?? [read(ANA, "Ana", 2)]).find((each) => each.page === page)),
    );
  }

  it("draws the kept list and articles before anything is read, as a list that is read to its end", () => {
    const shelf = memoryShelf();
    leave(shelf);
    openCache(sealer, shelf);
    const { pages } = articles();
    const state = pages.getState();
    expect(state).toMatchObject({ status: "ready", more: false, store: "store-a", total: 2 });
    expect(state.pages.map((each) => each.title)).toEqual(["Ana", "Ben"]);
    expect(state.articles.get(ANA)?.article).toBe("Ana is kind.");
  });

  it("restores nothing when the live list came first, and drops a bad shape", () => {
    const first = memoryShelf();
    leave(first);
    const live = articles();
    const { chat } = chatWith({ status: "ready", store: "store-b", pages: [listed(BEN, "Ben", 1, 1000)], count: 1 });
    live.pages.link(chat);
    live.pages.watch();
    openCache(sealer, first);
    expect(live.pages.getState()).toMatchObject({ status: "ready", store: "store-b" });
    expect(live.pages.getState().pages.map((each) => each.title)).toEqual(["Ben"]);
    closeCache({ wipe: true });
    const bad = memoryShelf();
    leftBehind(bad, LIST_SLOT, { v: 1, store: 7, pages: [] });
    openCache(sealer, bad);
    const next = articles();
    expect(next.pages.getState().pages).toEqual([]);
    expect(readCached(LIST_SLOT, isKeptList)).toBeUndefined();
  });

  it("puts off the reads asked while the kept list stands in, and makes them when the live list is whole", async () => {
    const shelf = memoryShelf();
    leave(shelf);
    openCache(sealer, shelf);
    const { pages } = articles();
    const held = chatWith();
    pages.link(held.chat);
    pages.watch();
    pages.getState();
    pages.read(BEN);
    expect(held.gets()).toEqual([]);
    held.tell({ status: "ready", store: "store-a", pages: [listed(ANA, "Ana", 2, 2000), listed(BEN, "Ben", 1, 1000)], count: 2 });
    await vi.advanceTimersByTimeAsync(0);
    // Ana's article is kept at the version listed: it needs no read. Ben's has none kept, and is read
    expect(held.gets()).toEqual([BEN]);
    expect(pages.getState().articles.get(ANA)?.article).toBe("Ana is kind.");
  });

  it("reads again a kept article whose page changed, drawing the kept one meanwhile, then the new one", async () => {
    const shelf = memoryShelf();
    leave(shelf);
    openCache(sealer, shelf);
    const { pages, states } = articles();
    const held = chatWith();
    pages.link(held.chat);
    pages.watch();
    pages.getState();
    held.tell({ status: "ready", store: "store-a", pages: [listed(ANA, "Ana", 3, 3000), listed(BEN, "Ben", 1, 1000)], count: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(held.gets()).toEqual([ANA]);
    expect(pages.getState().articles.get(ANA)?.version).toBe(2);
    const [, requestId] = held.asked.find((each) => Array.isArray(each) && each[0] === "get") as [string, string];
    // the newer article lands: it takes the kept one's place, and the page was never without an article
    held.hear({ kind: "page_article", requestId, outcome: "answered", read: read(ANA, "Ana", 3, "Ana is kinder.") });
    expect(pages.getState().articles.get(ANA)).toMatchObject({ version: 3, article: "Ana is kinder." });
    expect(states.every((state) => (state as { articles: ReadonlyMap<string, PageRead> }).articles.has(ANA))).toBe(true);
  });

  it("does not use an article kept under another store than the live list's", async () => {
    const shelf = memoryShelf();
    leave(shelf);
    openCache(sealer, shelf);
    const { pages } = articles();
    const held = chatWith();
    pages.link(held.chat);
    pages.watch();
    pages.getState();
    held.tell({ status: "ready", store: "store-b", pages: [listed(ANA, "Ana", 2, 2000)], count: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(pages.getState().articles.has(ANA)).toBe(false);
    expect(pages.getState().store).toBe("store-b");
  });

  it("keeps the live list and articles once whole, and writes nothing while only waiting", async () => {
    const shelf = memoryShelf();
    leave(shelf);
    openCache(sealer, shelf);
    const { pages } = articles();
    const held = chatWith();
    pages.link(held.chat);
    pages.watch();
    pages.getState();
    // a wait: nothing replaces what is kept
    held.tell({ status: "loading" });
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(readCached(LIST_SLOT, isKeptList)?.pages).toHaveLength(2);
    // whole: the list as your Sylo has it is kept, and the kept article stays in the articles kept
    held.tell({ status: "ready", store: "store-a", pages: [listed(ANA, "Ana", 2, 2000)], count: 1 });
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(readCached(LIST_SLOT, isKeptList)?.pages.map((each) => each.title)).toEqual(["Ana"]);
    expect(readCached(PAGES_SLOT, isKeptPages)?.reads.map((each) => each.page)).toEqual([ANA]);
  });

  it("drops what was kept when your Sylo says it keeps no page now, rather than writing an empty list", async () => {
    const shelf = memoryShelf();
    leave(shelf);
    openCache(sealer, shelf);
    const { pages } = articles();
    const held = chatWith();
    pages.link(held.chat);
    pages.watch();
    pages.getState();
    held.tell({ status: "ready", store: "store-a", pages: [], count: 0 });
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(readCached(LIST_SLOT, isKeptList)).toBeUndefined();
    expect(readCached(PAGES_SLOT, isKeptPages)).toBeUndefined();
  });

  it("lets go of what was kept at a sign-out", async () => {
    const shelf = memoryShelf();
    leave(shelf);
    openCache(sealer, shelf);
    const { pages } = articles();
    expect(pages.getState().pages).toHaveLength(2);
    pages.unlink();
    expect(pages.getState().pages).toHaveLength(0);
  });
});

describe("the pictures", () => {
  const uri = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

  beforeEach(() => {
    usePictures.setState({ held: {}, versions: {}, local: {}, problem: {}, waiting: {} });
  });

  it("restores the kept pictures when the cache opens, and the sync then asks only for what changed", () => {
    const stop = keepPictures();
    const shelf = memoryShelf();
    leftBehind(shelf, PICTURES_SLOT, keptPictures({ you: uri, AAECAwQFBgcICQoLDA0ODw: uri }, { you: 3, AAECAwQFBgcICQoLDA0ODw: 1 }));
    openCache(sealer, shelf);
    expect(usePictures.getState().held.you).toBe(uri);
    expect(usePictures.getState().versions).toMatchObject({ you: 3 });
    // linking the session keeps them
    const asked: string[][] = [];
    let heard: ((event: { held: { key: string; version: number }[] }) => void) | undefined;
    const chat = {
      onPicture: () => () => undefined,
      onPictures: (listener: typeof heard) => {
        heard = listener;
        return () => undefined;
      },
      getPictures: (keys: string[]) => asked.push(keys),
    };
    const unlink = linkPictures(chat as never);
    expect(usePictures.getState().held.you).toBe(uri);
    heard?.({ held: [{ key: "you", version: 3 }] });
    // the one the list no longer holds is let go; the one it holds at the version kept is not asked for
    expect(Object.keys(usePictures.getState().held)).toEqual(["you"]);
    expect(asked).toEqual([]);
    unlink();
    expect(usePictures.getState().held).toEqual({});
    stop();
  });

  it("restores nothing when the sync came first", () => {
    const stop = keepPictures();
    const shelf = memoryShelf();
    leftBehind(shelf, PICTURES_SLOT, keptPictures({ you: uri }, { you: 1 }));
    usePictures.getState().hold("sylo", uri, 2);
    openCache(sealer, shelf);
    expect(Object.keys(usePictures.getState().held)).toEqual(["sylo"]);
    stop();
  });

  it("drops a bad shape, and keeps the pictures as the person removes them down to none", async () => {
    const stop = keepPictures();
    const shelf = memoryShelf();
    leftBehind(shelf, PICTURES_SLOT, { v: 1, held: { you: 5 }, versions: {} });
    openCache(sealer, shelf);
    expect(usePictures.getState().held).toEqual({});
    expect(readCached(PICTURES_SLOT, isKeptPictures)).toBeUndefined();
    usePictures.getState().hold("sylo", uri, 1);
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(readCached(PICTURES_SLOT, isKeptPictures)?.held).toEqual({ sylo: uri });
    // the last picture removed is written too: the deleted one is not on the shelf at the next launch
    usePictures.getState().reset();
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(readCached(PICTURES_SLOT, isKeptPictures)?.held).toEqual({});
    stop();
  });

  it("writes the pictures a moment after they change, and not for what is not a picture", async () => {
    const stop = keepPictures();
    openCache(sealer, memoryShelf());
    usePictures.getState().hold("you", uri, 1);
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(readCached(PICTURES_SLOT, isKeptPictures)?.held).toEqual({ you: uri });
    writeCached(PICTURES_SLOT, keptPictures({ you: uri, extra: uri }, {}));
    // a picture chosen and not sent yet is the device's own doing, and a problem is a word: neither is kept
    usePictures.getState().put("sylo", uri);
    usePictures.getState().refuse("sylo", "invalid");
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    expect(Object.keys(readCached(PICTURES_SLOT, isKeptPictures)?.held ?? {})).toEqual(["you", "extra"]);
    expect(pickPictures(usePictures.getState())).toBe(pickPictures(usePictures.getState()));
    stop();
  });
});

describe("the whole of it, as a launch draws it", () => {
  const ANA = { name: "Ana", kind: "person" as const };
  const CASA = { name: "Casa Lume", kind: "place" as const };
  const NOTES: PretendNote[] = [
    { text: "Ana likes the back room at Casa Lume", ago: 5 * MINUTE, about: [ANA, CASA], by: "you" },
    { text: "Ana is vegetarian", ago: 60 * MINUTE, about: [ANA] },
    { text: "Takes coffee black", ago: 180 * MINUTE },
  ];
  const ANA_PAGE: PretendPage = {
    subject: ANA,
    article: (notes) => {
      const [newest, oldest] = notes.about("Ana");
      return `[fact diet]: <Vegetarian [^n${oldest}]>\n[link knows]: <place/casa-lume [^n${newest}]>\n\nAna is a friend.[^n${oldest}] She likes [[place/casa-lume|Casa Lume]].[^n${newest}]`;
    },
    by: "sylo",
    ago: 30 * MINUTE,
  };

  /** One launch: the sources as the app builds them, a session on them, and the pages as the screens read them. */
  async function launch(open: boolean) {
    // every launch starts at the same moment, as the pretend Sylo dates its notes from its clock
    vi.setSystemTime(AT);
    const sylo = new PretendSylo({ now: () => Date.now(), notes: NOTES, minor: PAGE_RECEIPTS_MINOR });
    new PretendPages(sylo, { now: () => Date.now(), pages: [ANA_PAGE] });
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
    const newId = () => `op-${++ops}`;
    const noted = new KeptNoted({ newId, handOver: async () => "shared" });
    const live = new KeptArticles({ newId });
    noted.link(chat);
    live.link(chat);
    const articles = new ArticlePages(live, { idOf: pageId, readAhead: 60 });
    const pages = new NotedPages(noted, { idOf: pageId, articles });
    chat.start();
    await vi.waitFor(() => expect(sylo.latest).toBeDefined());
    vi.setSystemTime(AT);
    pages.subscribe(() => undefined);
    if (open) sylo.latest?.open();
    return {
      sylo,
      noted,
      live,
      articles,
      pages,
      connect: async () => {
        // the pretend Sylo dates its notes from its clock: the same moment as the first launch's
        vi.setSystemTime(AT);
        sylo.latest?.open();
        await vi.advanceTimersByTimeAsync(0);
      },
      /** What the front, the index and a page draw of each page, apart from where it came from. */
      drawn: () =>
        pages.getState().pages.map((page) => ({
          id: page.id,
          kind: page.kind,
          name: page.name,
          second: page.second,
          preview: page.preview,
          ring: page.ring,
          lines: page.lines.map((line) => [line.id, line.text, line.at]),
          links: page.links,
          lead: page.lead,
          article: page.article?.read.article,
        })),
    };
  }

  it("paints the front, the index and a page from the cache at once, and the live answer changes nothing the eye can see", async () => {
    const shelf = memoryShelf();
    openCache(sealer, shelf);
    const first = await launch(true);
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 100);
    const live = first.drawn();
    expect(live.map((page) => page.name)).toEqual(expect.arrayContaining(["Ana", "Casa Lume"]));
    expect(live.find((page) => page.name === "Ana")?.lead?.[0]).toEqual({ text: "Ana is a friend." });
    // the app is closed and opened again: nothing is connected yet
    closeCache({ wipe: false });
    openCache(sealer, shelf);
    const second = await launch(false);
    expect(second.pages.getState().loading).toBe(false);
    expect(second.sylo.asked.filter((frame) => frame.type === "notes_list")).toHaveLength(0);
    const painted = second.drawn();
    expect(painted).toEqual(live);
    await second.connect();
    await vi.advanceTimersByTimeAsync(200);
    expect(second.noted.getState().status).toBe("ready");
    expect(second.drawn()).toEqual(live);
  });

  it("draws bones, as before, on a launch with nothing kept", async () => {
    openCache(sealer, memoryShelf());
    const first = await launch(false);
    expect(first.pages.getState().loading).toBe(true);
  });
});
