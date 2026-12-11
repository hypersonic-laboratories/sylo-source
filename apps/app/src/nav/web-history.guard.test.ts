/**
 * The web's history never asks the browser for an entry before the app's first. expo-router's `createMemoryHistory` (build/fork, the patched copy the web build runs)
 * counted from the entry it had written last, not from the one the browser was on: the browser's own Back moved the document without telling it, so the next
 * `history.go(-1)` (which expo-router's linking makes for a tab navigator whose history got shorter) went one entry past the app's first, to about:blank in a fresh tab
 * and to the page before in a longer session. This drives that module against a browser that keeps entries as one does, with a page the app did not make before them.
 */
import { afterEach, describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as stack-hidden.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const require = (node.getBuiltinModule("node:module") as { createRequire(url: string): NodeRequire }).createRequire(import.meta.url);
type NodeRequire = { (id: string): unknown; resolve(id: string): string };

type Entry = { state: { id?: string } | null; url: string };
type Listener = () => void;

/** A browser: a list of entries and the one it is on, `popstate` after a move, and a first entry that is another page (the one a person came from). */
function browser(opts: { sessionStorage?: boolean } = {}) {
  const entries: Entry[] = [
    { state: null, url: "https://elsewhere.example/" },
    { state: null, url: "/mepedia" },
  ];
  let at = 1;
  const listeners = new Set<Listener>();
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const fire = () => queueMicrotask(() => [...listeners].forEach((l) => l()));
  const go = (n: number) => {
    const to = at + n;
    if (to < 0 || to >= entries.length) return;
    at = to;
    fire();
  };
  const win = {
    history: {
      get state() {
        return entries[at]?.state ?? null;
      },
      pushState(state: Entry["state"], _title: string, url: string) {
        entries.splice(at + 1);
        entries.push({ state, url });
        at = entries.length - 1;
      },
      replaceState(state: Entry["state"], _title: string, url: string) {
        entries[at] = { state, url };
      },
      go,
    },
    document: { title: "" },
    // the tab's own storage: it outlives a reload, as the entries do
    sessionStorage: opts.sessionStorage === false ? undefined : storage,
    location: { hash: "" },
    addEventListener: (type: string, l: Listener) => type === "popstate" && listeners.add(l),
    removeEventListener: (type: string, l: Listener) => type === "popstate" && listeners.delete(l),
  };
  return {
    win,
    go,
    url: () => entries[at]?.url ?? "",
    left: () => at === 0,
    /** Every entry's address, in order (what the browser holds, whoever wrote it). */
    urls: () => entries.map((e) => e.url),
    /** A reload: the document goes, its entries and the tab's storage stay, and its listeners go with it. */
    reload: () => listeners.clear(),
    /** An address typed into the bar: a new document on a new entry after this one (the ones after this one are dropped), with no state of its own. */
    typed: (url: string) => {
      listeners.clear();
      entries.splice(at + 1);
      entries.push({ state: null, url });
      at = entries.length - 1;
    },
  };
}

const g = globalThis as unknown as { window?: unknown; location?: unknown };

function memoryHistory() {
  const entry = require.resolve("expo-router");
  const file = `${entry.slice(0, entry.indexOf("/build/"))}/build/fork/createMemoryHistory.js`;
  return { file, create: (require(file) as { createMemoryHistory(): MemoryHistory }).createMemoryHistory };
}

type MemoryHistory = {
  push(entry: { path: string; state: object }): void;
  replace(entry: { path: string; state: object }): void;
  go(n: number): Promise<void> | undefined;
  get(index: number): { path: string; state?: object } | undefined;
  readonly index: number;
};

const settle = () => new Promise((r) => setTimeout(r, 10));

afterEach(() => {
  g.window = undefined;
  g.location = undefined;
});

describe("the web's memory history follows the browser's own Back and Forward", () => {
  it("does not leave the app when asked to go back from the app's first entry after the browser's Back", async () => {
    const b = browser();
    g.window = b.win;
    g.location = b.win.location;
    const history = memoryHistory().create();
    history.replace({ path: "/mepedia", state: {} }); // the page the app opened on
    history.push({ path: "/mepedia/import", state: {} }); // a page opened inside it
    expect(b.url()).toBe("/mepedia/import");

    b.go(-1); // the browser's Back button: no call into the history
    await settle();
    expect(b.url()).toBe("/mepedia");
    expect(history.index).toBe(0);

    await history.go(-1); // what expo-router's linking asks for when a navigator's history got shorter
    expect(b.url()).toBe("/mepedia");
    expect(b.left()).toBe(false);
  });

  it("goes back the entries it was asked, when the browser has stepped through some of them", async () => {
    const b = browser();
    g.window = b.win;
    g.location = b.win.location;
    const history = memoryHistory().create();
    history.replace({ path: "/a", state: {} });
    history.push({ path: "/b", state: {} });
    history.push({ path: "/c", state: {} });
    history.push({ path: "/d", state: {} });
    b.go(-2); // /b
    await settle();
    await history.go(-3); // more than there is: as far as the app's first entry, and no further
    expect(b.url()).toBe("/a");
    expect(b.left()).toBe(false);
  });

  it("is carried by the expo-router patch the workspace lists", () => {
    const patch = fs.readFileSync(filePathOf(new URL("../../../../patches/expo-router@57.0.24.patch", import.meta.url)), "utf8");
    expect(patch).toContain("diff --git a/build/fork/createMemoryHistory.js b/build/fork/createMemoryHistory.js");
    const installed = fs.readFileSync(memoryHistory().file, "utf8");
    expect(installed).toContain("window.addEventListener('popstate'");
    expect(installed).toContain("sylo.memoryHistory");
  });
});

describe("the web's memory history survives a reload", () => {
  const ELSEWHERE = "https://elsewhere.example/";
  /** The page a load of the app starts: a window on this browser and a fresh memory history, as a reload gives. */
  const load = (b: ReturnType<typeof browser>) => {
    g.window = b.win;
    g.location = b.win.location;
    return memoryHistory().create();
  };
  /** A person's session: Chat, Things, Mepedia, then a page of Mepedia, each one more entry. */
  const session = (b: ReturnType<typeof browser>) => {
    const history = load(b);
    history.replace({ path: "/chat", state: {} });
    for (const path of ["/things", "/mepedia", "/mepedia/import"]) history.push({ path, state: {} });
    expect(b.urls()).toEqual([ELSEWHERE, "/chat", "/things", "/mepedia", "/mepedia/import"]);
    return history;
  };

  it("walks Back and Forward through the entries behind a reloaded page, and rewrites none of them", async () => {
    const b = browser();
    session(b);
    b.reload();
    const history = load(b);
    history.replace({ path: "/mepedia/import", state: {} }); // what the app does once it has drawn the page it reloaded on
    expect(history.index).toBe(3);

    b.go(-1); // the browser's Back, straight after the reload
    await settle();
    expect(b.url()).toBe("/mepedia");
    expect(history.index).toBe(2);
    history.replace({ path: "/mepedia", state: {} }); // the app, having shown that page, writes what it shows
    b.go(-1);
    await settle();
    expect(b.url()).toBe("/things");
    expect(history.index).toBe(1);
    history.replace({ path: "/things", state: {} });

    b.go(1);
    await settle();
    expect(b.url()).toBe("/mepedia");
    b.go(1);
    await settle();
    expect(b.url()).toBe("/mepedia/import");
    expect(history.index).toBe(3);
    expect(b.urls()).toEqual([ELSEWHERE, "/chat", "/things", "/mepedia", "/mepedia/import"]);
  });

  it("keeps the screen state of the entries behind a reload, so a Back onto one restores that screen", async () => {
    const b = browser();
    const first = load(b);
    first.replace({ path: "/chat", state: { tab: "chat" } });
    first.push({ path: "/mepedia", state: { tab: "mepedia", stack: ["index"] } });
    first.push({ path: "/mepedia/import", state: { tab: "mepedia", stack: ["index", "import"] } });
    b.reload();
    const history = load(b);
    history.replace({ path: "/mepedia/import", state: { tab: "mepedia", stack: ["index", "import"] } });
    expect(history.get(1)).toMatchObject({ path: "/mepedia", state: { tab: "mepedia", stack: ["index"] } });
    expect(history.get(0)).toMatchObject({ path: "/chat", state: { tab: "chat" } });
  });

  it("goes back the entries it was asked after a reload, and a push after one drops the entries ahead", async () => {
    const b = browser();
    session(b);
    b.go(-2); // on Things
    await settle();
    b.reload();
    const history = load(b);
    history.replace({ path: "/things", state: {} });
    expect(history.index).toBe(1);
    history.push({ path: "/library", state: {} });
    expect(b.urls()).toEqual([ELSEWHERE, "/chat", "/things", "/library"]);
    await history.go(-5); // as far as the app's first entry, no further
    expect(b.url()).toBe("/chat");
    expect(b.left()).toBe(false);
  });

  it("starts the list again at an address typed in, and goes back no further than the page", async () => {
    const b = browser();
    session(b);
    b.go(-1); // on Mepedia
    await settle();
    b.typed("/library"); // a new document on a new entry: no id of its own
    const history = load(b);
    history.replace({ path: "/library", state: {} });
    expect(history.index).toBe(0);
    await history.go(-1); // there is nothing before it that it knows: it does not ask the browser for the entry before
    expect(b.url()).toBe("/library");
    expect(b.urls()).toEqual([ELSEWHERE, "/chat", "/things", "/mepedia", "/library"]);
  });

  it("starts the list again at an entry it never wrote, and writes to none but that one", async () => {
    const b = browser();
    session(b);
    b.reload();
    // the session storage went (a tab restored by the browser, an older build): the entries behind the page are strangers
    (b.win.sessionStorage as { setItem(k: string, v: string): void }).setItem("sylo.memoryHistory", "{not json");
    const history = load(b);
    history.replace({ path: "/mepedia/import", state: {} });
    b.go(-1);
    await settle();
    history.replace({ path: "/mepedia", state: {} });
    expect(b.urls()).toEqual([ELSEWHERE, "/chat", "/things", "/mepedia", "/mepedia/import"]);
  });

  it("works where the browser has no session storage", async () => {
    const b = browser({ sessionStorage: false });
    const history = load(b);
    history.replace({ path: "/mepedia", state: {} });
    history.push({ path: "/mepedia/import", state: {} });
    b.go(-1);
    await settle();
    expect(history.index).toBe(0);
    expect(b.url()).toBe("/mepedia");
  });
});
