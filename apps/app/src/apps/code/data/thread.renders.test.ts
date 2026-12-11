/**
 * What the stream costs the screen, by behaviour: a cached session is in the first frame, a block draws the row it adds and no other, a list change draws no
 * thread row, and switching sessions never replaces the route. The rows are drawn by a list that redraws a cell only when its item is another object, as the app's.
 */
import { createElement, memo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

// react-native needs a bundler to parse; the data layer reads only these two names from it
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
const setParams = vi.fn();
const replace = vi.fn();
vi.mock("expo-router", () => ({ router: { setParams: (p: unknown) => setParams(p), replace: (p: unknown) => replace(p) } }));

import { setForeground } from "../store";
import type { ListItem } from "../thread/items";
import { listItemsOf } from "../thread/items";
import { closeCodeCache, codeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import { resetSessions, useSessions } from "./sessions";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport } from "./transport";
import { type ThreadState, useThread } from "./useThread";
import type { WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
let root: HookRoot;
let mac: FakeMac;
const drawn = new Map<string, number>();
const count = (name: string) => drawn.set(name, (drawn.get(name) ?? 0) + 1);

const RowProbe = memo(function RowProbe({ l }: { l: ListItem }) {
  count(`row:${l.id}`);
  return null;
});
const Header = memo(function Header() {
  count("header");
  return null;
});
const Composer = memo(function Composer() {
  count("composer");
  return null;
});
let held = new Map<string, ListItem>();
let last: ThreadState | undefined;
function Screen({ transport }: { transport: ReturnType<typeof createTransport> }) {
  const t = useThread(KEY, { transport });
  last = t;
  // the sidebar's own subscription: a list change reaches this component and must reach no row
  useSessions((s) => s.order);
  count("screen");
  const items = listItemsOf(t.rows, held, 1_800_000_000_000, () => 1);
  held = new Map(items.map((i) => [i.id, i]));
  return createElement(
    "div",
    null,
    createElement(Header, { key: "header" }),
    ...items.map((l) => createElement(RowProbe, { key: l.id, l })),
    createElement(Composer, { key: "composer" }),
  );
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  root.flush();
};
const rowDraws = () => [...drawn.entries()].filter(([k]) => k.startsWith("row:")).reduce((n, [, v]) => n + v, 0);

beforeEach(() => {
  drawn.clear();
  held = new Map();
  last = undefined;
  setParams.mockClear();
  replace.mockClear();
  resetSessions();
  closeCodeCache(true);
  root = hookRoot();
  mac = createFakeMac({ blocks: Array.from({ length: 12 }, (_, i) => blockN(i)) });
});
afterEach(() => {
  setForeground(undefined);
  root.unmount();
  closeCodeCache(true);
});

describe("opening a session", () => {
  it("draws the cached rows in the first commit, with no second commit before the Mac answers", async () => {
    openCodeCache(fakeSealer(), memoryShelf());
    const warm = createFakeMac({ blocks: Array.from({ length: 12 }, (_, i) => blockN(i)) });
    const t0 = createTransport(warm.link, warm.sendVia);
    root.render(createElement(Screen, { transport: t0 }));
    await settle();
    const rows = last?.rows ?? [];
    expect(rows.length).toBe(12);
    // keep what the Mac said, as the app does a moment after a change
    codeCache()?.writeThread("h1.s1", rows, { hasOlder: false });
    root.unmount();
    drawn.clear();
    held = new Map();
    root = hookRoot();
    const t1 = createTransport(mac.link, mac.sendVia);
    root.render(createElement(Screen, { transport: t1 }));
    // the render is synchronous; no frame has been heard yet
    expect(drawn.get("screen")).toBe(1);
    expect(rowDraws()).toBe(12);
    expect(last?.phase).toBe("ready");
  });

  it("a block that arrives draws exactly its own row, and the header and the composer not at all", async () => {
    const transport = createTransport(mac.link, mac.sendVia);
    root.render(createElement(Screen, { transport }));
    await settle();
    expect(last?.rows.length).toBe(12);
    drawn.clear();
    mac.push(blockN(12));
    await settle();
    expect(last?.rows.length).toBe(13);
    // its own row, and the newest message of the person's, which a session row after it turns to Read
    expect(rowDraws()).toBe(2);
    expect(drawn.get("row:b000012#0")).toBe(1);
    expect(drawn.get("header") ?? 0).toBe(0);
    expect(drawn.get("composer") ?? 0).toBe(0);
  });

  it("a change to the list of sessions draws no thread row", async () => {
    const transport = createTransport(mac.link, mac.sendVia);
    root.render(createElement(Screen, { transport }));
    await settle();
    drawn.clear();
    transport.dispose();
    useSessions.getState().applyDelta(
      {
        type: "data_sessions",
        chan: 9,
        upserts: [{ hostId: "h1", session: "s9", title: "Another", folder: "~/x", state: "working", lastActivityAt: 5 }],
        removes: [],
      },
      "h1",
    );
    await settle();
    expect(drawn.get("screen")).toBeGreaterThan(0);
    expect(rowDraws()).toBe(0);
    expect(drawn.get("header") ?? 0).toBe(0);
  });

  it("switching to another session is a state change: the address gets a parameter once the thread is drawn and the route is never replaced", async () => {
    useSessions.getState().open("s2");
    expect(useSessions.getState().openKey).toBe("s2");
    expect(setParams).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(setParams).toHaveBeenCalledWith({ id: "s2" }), { timeout: 2000 });
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("merging blocks", () => {
  it("an overlapping backfill, deltas and a page never draw a block twice", async () => {
    const big = createFakeMac({ blocks: Array.from({ length: 300 }, (_, i) => blockN(i)), tail: 40 });
    const transport = createTransport(big.link, big.sendVia);
    root.render(createElement(Screen, { transport }));
    await settle();
    expect(last?.rows.length).toBe(40);
    big.push(blockN(300));
    big.push(blockN(301));
    // the same blocks again, as a reconnect's gap or a page that reaches the tail would bring them
    big.push(blockN(301));
    await settle();
    last?.loadOlder();
    await settle();
    await settle();
    const ids = (last?.rows ?? []).map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(200);
  });
});

describe("while Remote's tab is hidden", () => {
  it("blocks that arrive cause 0 renders, and the thread shows them all once the tab is in front", async () => {
    let front = true;
    const comings = new Set<() => void>();
    setForeground({
      active: () => front,
      onActive: (l) => {
        comings.add(l);
        return () => comings.delete(l);
      },
    });
    const transport = createTransport(mac.link, mac.sendVia);
    root.render(createElement(Screen, { transport }));
    await settle();
    expect(last?.rows.length).toBe(12);
    front = false;
    drawn.clear();
    mac.push(blockN(12));
    mac.push(blockN(13));
    await settle();
    expect([...drawn.values()].reduce((n, v) => n + v, 0)).toBe(0);
    expect(last?.rows.length).toBe(12);
    front = true;
    for (const l of [...comings]) l();
    await settle();
    expect(last?.rows.length).toBe(14);
    // the two rows, and the person's newest message turning to Read
    expect(rowDraws()).toBe(3);
  });
});
