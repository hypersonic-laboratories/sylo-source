/**
 * An invite link opened in the web build: its fragment (the invite's secret) is gone from the address before the router starts, and stays out
 * of everything the router keeps. A browser that keeps entries as one does (the workspace has no DOM library) carries a page opened at
 * `/i#…`; the entry's take runs, then the router's own pieces run as they do on the page: the first state's path (useLinking reads pathname +
 * search + hash), its params, and the patched memory history that writes the tab's saved history (`sylo.memoryHistory`) and the address, through
 * one push and one back. Neither the address, the saved history nor the route's params hold any part of the fragment.
 */
import { getUrlWithReactNavigationConcessions, parseQueryParams } from "expo-router/build/fork/getStateFromPath-forks";
import { afterEach, describe, expect, it } from "vitest";
import { HISTORY_KEY, takeEntryInvite, takeInviteFragment } from "./invite-fragment.ts";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const require = (node.getBuiltinModule("node:module") as { createRequire(url: string): (id: string) => unknown }).createRequire(import.meta.url) as ((
  id: string,
) => unknown) & { resolve(id: string): string };

const SECRET = "2.AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB.CCCC";

type Entry = { state: unknown; url: string };

function browser(start: string, saved?: string) {
  const entries: Entry[] = [{ state: { id: "router-first" }, url: start }];
  let at = 0;
  const kept = new Map<string, string>(saved === undefined ? [] : [[HISTORY_KEY, saved]]);
  const listeners = new Set<() => void>();
  const location = {
    get href() {
      return `https://app.example${entries[at]?.url ?? ""}`;
    },
    get pathname() {
      return new URL(this.href).pathname;
    },
    get search() {
      return new URL(this.href).search;
    },
    get hash() {
      return new URL(this.href).hash;
    },
  };
  const win = {
    location,
    history: {
      get state() {
        return entries[at]?.state ?? null;
      },
      pushState(state: unknown, _title: string, url: string) {
        entries.splice(at + 1);
        entries.push({ state, url });
        at = entries.length - 1;
      },
      replaceState(state: unknown, _title: string, url: string) {
        entries[at] = { state, url };
      },
      go(n: number) {
        at = Math.max(0, Math.min(entries.length - 1, at + n));
        queueMicrotask(() => [...listeners].forEach((l) => l()));
      },
    },
    document: { title: "" },
    sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) },
    addEventListener: (type: string, l: () => void) => type === "popstate" && listeners.add(l),
    removeEventListener: (type: string, l: () => void) => type === "popstate" && listeners.delete(l),
  };
  return { win, entries, saved: () => kept.get(HISTORY_KEY) ?? "", urls: () => entries.map((e) => e.url) };
}

const g = globalThis as unknown as { window?: unknown; location?: unknown };
afterEach(() => {
  g.window = undefined;
  g.location = undefined;
});

function memoryHistory() {
  const entry = require.resolve("expo-router");
  const file = `${entry.slice(0, entry.indexOf("/build/"))}/build/fork/createMemoryHistory.js`;
  return (require(file) as { createMemoryHistory(): MemoryHistory }).createMemoryHistory();
}
type MemoryHistory = {
  push(e: { path: string; state: object }): void;
  replace(e: { path: string; state: object }): void;
  go(n: number): Promise<void> | undefined;
};

describe("an invite link opened in the web build", () => {
  it("leaves the address before the router starts, and stays out of the address, the saved history and the route's params through a push and a back", async () => {
    const b = browser(`/i#${SECRET}`);
    const holder = {};
    takeInviteFragment(b.win, holder, () => undefined);
    // the address lost its fragment, and the router's own state for the entry is as it was
    expect(b.win.location.href).toBe("https://app.example/i");
    expect(b.win.history.state).toEqual({ id: "router-first" });
    // held in memory for the invite screen, once
    expect(takeEntryInvite(holder)).toEqual({ route: "/i", fragment: `#${SECRET}` });
    expect(takeEntryInvite(holder)).toBeUndefined();

    // the router's first state: what useLinking reads, and the params it makes of it
    const { pathname, search, hash } = b.win.location;
    const read = getUrlWithReactNavigationConcessions(`${pathname}${search}${hash}`);
    expect(read.hash).toBe("");
    expect(JSON.stringify(parseQueryParams(`${pathname}${search}`, { name: "i" }, undefined, read.hash) ?? {})).not.toContain("AAAA");

    // the patched memory history writes the address and the tab's saved history
    g.window = b.win;
    g.location = b.win.location;
    const history = memoryHistory();
    history.replace({ path: "/i", state: { routes: [{ name: "i", params: {} }] } });
    history.push({ path: "/settings/people", state: {} });
    await history.go(-1);
    await new Promise((r) => setTimeout(r, 10));
    for (const where of [b.saved(), b.urls().join(" "), b.win.location.href]) {
      expect(where).not.toContain("#");
      expect(where).not.toContain("AAAA");
    }
  });

  it("keeps nothing of a group's link but that it was one", () => {
    const b = browser("/g#anything-at-all");
    const holder = {};
    takeInviteFragment(b.win, holder, () => undefined);
    expect(b.win.location.href).toBe("https://app.example/g");
    expect(takeEntryInvite(holder)).toEqual({ route: "/g" });
  });

  it("scrubs a saved history entry an earlier build wrote with an invite's fragment, and keeps the rest", () => {
    const saved = JSON.stringify({
      items: [
        { id: "a", path: "/chat" },
        { id: "b", path: `/i#${SECRET}`, state: { routes: [{ name: "i", params: { "#": SECRET } }] } },
        { id: "c", path: "/mepedia" },
      ],
    });
    const b = browser("/chat", saved);
    takeInviteFragment(b.win, {}, () => undefined);
    expect(b.saved()).not.toContain("AAAA");
    expect((JSON.parse(b.saved()) as { items: { id: string }[] }).items.map((item) => item.id)).toEqual(["a", "c"]);
    expect(b.win.location.href).toBe("https://app.example/chat");
  });

  it("lets a held invite go if no screen took it soon", () => {
    const b = browser(`/i#${SECRET}`);
    const holder = {};
    const timers: (() => void)[] = [];
    takeInviteFragment(b.win, holder, (run) => void timers.push(run));
    for (const run of timers) run();
    expect(takeEntryInvite(holder)).toBeUndefined();
  });

  it("changes nothing on any other address", () => {
    const b = browser("/p#K7MPQ9WX4J");
    takeInviteFragment(b.win, {}, () => undefined);
    expect(b.win.location.href).toBe("https://app.example/p#K7MPQ9WX4J");
  });
});
