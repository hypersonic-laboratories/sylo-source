/**
 * A thread never shows a bare or older one while it waits: a watch whose open did not go is sent when the link is heard from, the thread of a session that was drawn
 * stays the same thread through a reconnect, and the earlier page is not asked for (or said to have failed) while the connection is down.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { filePathOf } from "../../../../test-support/file-path";
import { setForeground } from "../store";
import { closeCodeCache, keepPlane, openCodeCache } from "./cache";
import { blockN } from "./fixture";
import { fakeSealer, memoryShelf } from "./test-rig";
import { bindTransport, createTransport, type StreamLink, streamPathFor, transportChanged } from "./transport";
import { type ThreadState, useThread } from "./useThread";
import type { DataFrame, WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };

function rig(open = true) {
  const state = { open, takes: true };
  const attempts: Record<string, unknown>[] = [];
  let emit: (f: DataFrame) => void = () => undefined;
  const reconnects = new Set<() => void>();
  const link: StreamLink = {
    send: (f) => {
      attempts.push(f);
      return state.open;
    },
    onFrame: (l) => {
      emit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    onReconnect: (l) => {
      reconnects.add(l);
      return () => reconnects.delete(l);
    },
    takesStream: () => state.takes,
  };
  const of = (kind: string) => attempts.filter((f) => f.type === "data_open" && f.kind === kind);
  return { link, state, of, emit: (f: DataFrame) => emit(f), reconnect: () => [...reconnects].forEach((l) => l()) };
}

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  bindTransport(undefined);
});
afterEach(() => {
  setForeground(undefined);
  closeCodeCache(true);
});

describe("a watch whose open did not go", () => {
  it("is sent when the connection is next heard from, once", () => {
    const r = rig(false);
    const t = createTransport(r.link, async () => ({ state: "written" }));
    t.watch(KEY, undefined, () => undefined);
    expect(r.of("remote_session")).toHaveLength(1);
    r.state.open = true;
    r.emit({ type: "data_sessions", chan: 999, full: true, upserts: [], removes: [] } as DataFrame);
    expect(r.of("remote_session")).toHaveLength(2);
    r.emit({ type: "data_sessions", chan: 999, full: true, upserts: [], removes: [] } as DataFrame);
    expect(r.of("remote_session")).toHaveLength(2);
  });

  it("is sent once after a reconnect", () => {
    const r = rig(false);
    const t = createTransport(r.link, async () => ({ state: "written" }));
    t.watch(KEY, undefined, () => undefined);
    r.state.open = true;
    r.reconnect();
    expect(r.of("remote_session")).toHaveLength(2);
  });
});

describe("the thread of a session already drawn", () => {
  it("opens its stream once the welcome names the plane, and never before, while the rows the device kept are drawn at once", () => {
    keepPlane("h1", true);
    const r = rig();
    r.state.takes = false;
    bindTransport(r.link, async () => ({ state: "written" }));
    expect(streamPathFor("h1")).toBe(false);
    r.state.takes = true;
    transportChanged({ speaks: true });
    expect(streamPathFor("h1")).toBe(true);
  });

  it("is drawn by CodeScreen with one ThreadView and no other thread", () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
    const screen = fs.readFileSync(filePathOf(new URL("../CodeScreen.tsx", import.meta.url)), "utf8");
    expect(screen).toMatch(/<ThreadView/);
    expect(screen).not.toMatch(/RemoteThread|pathToDraw|threadPath|startHandoff/);
  });
});

describe("earlier messages while the connection is down", () => {
  let root: HookRoot;
  let last: ThreadState | undefined;
  function Probe({ transport }: { transport: ReturnType<typeof createTransport> }) {
    last = useThread(KEY, { transport, live: true });
    return null;
  }
  beforeEach(() => {
    root = hookRoot();
  });
  afterEach(() => root.unmount());

  it("asks nothing and says nothing failed, then asks once when the connection is back", () => {
    const r = rig();
    const t = createTransport(r.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    const chan = r.of("remote_session")[0]?.chan as number;
    r.emit({ type: "data_blocks", chan, epoch: 1, seq: 1, blocks: [blockN(5), blockN(6)], reset: true, hasMoreBefore: true });
    root.flush();
    expect(last?.hasOlder).toBe(true);
    r.state.takes = false;
    last?.loadOlder();
    last?.loadOlder();
    root.flush();
    expect(r.of("remote_page")).toHaveLength(0);
    expect(last?.olderFailed).toBe(false);
    r.state.takes = true;
    r.reconnect();
    root.flush();
    expect(r.of("remote_page")).toHaveLength(1);
    expect(last?.olderFailed).toBe(false);
  });
});
