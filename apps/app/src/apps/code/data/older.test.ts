/**
 * A reader at the top of a long session reaches its first line: a page asked from a block the Mac cannot place is asked again from the next one, and a refused
 * open is tried again on the short backoff, not at the 45 s liveness.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { setForeground } from "../store";
import { closeCodeCache, openCodeCache } from "./cache";
import { blockN } from "./fixture";
import { fakeSealer, memoryShelf } from "./test-rig";
import { bindTransport, createTransport, type StreamLink } from "./transport";
import { FAST_REFUSAL_TRIES, reopenAfter, retriesRefusal, type ThreadState, UNANSWERED_TRIES, unansweredAfter, useThread } from "./useThread";
import type { Block, DataFrame, DataOpen, WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };

/** A Mac holding `blocks`, whose pages name a block by id and refuse (`not_found`) the ones `places` does not know. */
function mac(blocks: Block[], places: (b: Block, n: number) => boolean, openAnswer?: (n: number) => string | undefined) {
  let emit: (f: DataFrame) => void = () => undefined;
  const opens: DataOpen[] = [];
  const pages: string[] = [];
  const link: StreamLink = {
    send: (frame) => {
      if (frame.type !== "data_open") return true;
      const o = frame as unknown as DataOpen;
      opens.push(o);
      queueMicrotask(() => {
        if (o.kind === "remote_session") {
          const refusal = openAnswer?.(opens.filter((x) => x.kind === "remote_session").length);
          if (refusal) return emit({ type: "data_refused", chan: o.chan, code: refusal } as DataFrame);
          return emit({ type: "data_blocks", chan: o.chan, epoch: 1, seq: 1, blocks: blocks.slice(-40), reset: true } as DataFrame);
        }
        if (o.kind !== "remote_page") return;
        pages.push(o.before ?? "");
        const at = blocks.findIndex((b) => b.id === o.before);
        if (at < 0 || !places(blocks[at] as Block, at)) return emit({ type: "data_refused", chan: o.chan, code: "not_found" } as DataFrame);
        const start = Math.max(0, at - (o.limit ?? 200));
        emit({
          type: "data_blocks",
          chan: o.chan,
          epoch: 1,
          seq: 1,
          blocks: blocks.slice(start, at),
          hasMoreBefore: start > 0,
          hasMoreAfter: true,
        } as DataFrame);
      });
      return true;
    },
    onFrame: (l) => {
      emit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    takesStream: () => true,
  };
  const live = (arrived: Block[], seq: number) => {
    const o = [...opens].reverse().find((x) => x.kind === "remote_session");
    emit({ type: "data_blocks", chan: o?.chan, epoch: 1, seq, blocks: arrived } as DataFrame);
  };
  return { link, opens, pages, live };
}

let root: HookRoot;
let last: ThreadState | undefined;
function Probe({ transport }: { transport: ReturnType<typeof createTransport> }) {
  last = useThread(KEY, { transport, live: true });
  return null;
}
const settle = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
  root.flush();
};

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  bindTransport(undefined);
  root = hookRoot();
});
afterEach(() => {
  vi.useRealTimers();
  setForeground(undefined);
  root.unmount();
  closeCodeCache(true);
});

describe("paging back through a long session", () => {
  it("reaches line 1 though most blocks are ones the Mac cannot place (a queued message carries no uuid)", async () => {
    const all = Array.from({ length: 1000 }, (_, i) => blockN(i, { order: String(i).padStart(8, "0") }));
    // only every seventh block is a place the Mac can page from
    const m = mac(all, (_, n) => n % 7 === 0);
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await settle();
    expect(last?.rows.length).toBe(40);
    for (let i = 0; i < 40 && last?.hasOlder; i++) {
      last?.loadOlder();
      await settle();
    }
    expect(last?.hasOlder).toBe(false);
    expect(last?.olderFailed).toBe(false);
    expect(last?.rows.length).toBe(1000);
    expect(last?.rows[0]?.id).toBe(all[0]?.id);
  });

  it("says it failed, after the tries, only when no block of the oldest few can be placed", async () => {
    vi.useFakeTimers();
    const all = Array.from({ length: 300 }, (_, i) => blockN(i, { order: String(i).padStart(8, "0") }));
    const m = mac(all, () => false);
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(0);
    root.flush();
    last?.loadOlder();
    await vi.advanceTimersByTimeAsync(20_000);
    root.flush();
    expect(last?.olderFailed).toBe(true);
    expect(m.pages.length).toBeLessThanOrEqual(8);
  });
});

describe("a refused open", () => {
  it("is opened again after the short backoff when the refusal can change, and not when it cannot", async () => {
    vi.useFakeTimers();
    const all = Array.from({ length: 50 }, (_, i) => blockN(i));
    const m = mac(
      all,
      () => true,
      (n) => (n === 1 ? "unavailable" : undefined),
    );
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(0);
    root.flush();
    expect(m.opens.filter((o) => o.kind === "remote_session")).toHaveLength(1);
    expect(last?.rows.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1_500);
    root.flush();
    expect(m.opens.filter((o) => o.kind === "remote_session")).toHaveLength(2);
    expect(last?.rows.length).toBe(40);
    expect(retriesRefusal("unavailable")).toBe(true);
    expect(retriesRefusal("not_found")).toBe(false);
  });

  it("is opened once more when nothing answers it in 8 s", async () => {
    vi.useFakeTimers();
    let answered = 0;
    const m = mac([blockN(0), blockN(1)], () => true);
    const quiet: StreamLink = {
      ...m.link,
      send: (f) => {
        if (f.type === "data_open" && f.kind === "remote_session" && answered++ === 0) {
          m.opens.push(f as unknown as DataOpen);
          return true;
        }
        return m.link.send(f);
      },
    };
    const t = createTransport(quiet, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(7_000);
    expect(answered).toBe(1);
    await vi.advanceTimersByTimeAsync(2_500);
    root.flush();
    expect(answered).toBe(2);
    expect(last?.rows.length).toBe(2);
  });

  it("is opened again at 8, 24 and 56 s while nothing answers, and then left to the liveness reopen", async () => {
    vi.useFakeTimers();
    const m = mac([blockN(0)], () => true);
    // a relay that never answers a session open
    const silent: StreamLink = {
      ...m.link,
      send: (f) => (f.type === "data_open" && f.kind === "remote_session" ? (m.opens.push(f as unknown as DataOpen), true) : m.link.send(f)),
    };
    const t = createTransport(silent, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    const at: number[] = [];
    for (let s = 1; s <= 70; s++) {
      const before = sessionOpens(m);
      await vi.advanceTimersByTimeAsync(1_000);
      if (sessionOpens(m) > before) at.push(s);
    }
    expect(at).toEqual([8, 24, 56]);
    expect(sessionOpens(m)).toBe(1 + UNANSWERED_TRIES);
  });

  it("is not opened again while Remote is not in front, and once when it is back", async () => {
    vi.useFakeTimers();
    let front = false;
    let back: (() => void) | undefined;
    setForeground({
      active: () => front,
      onActive: (l) => {
        back = l;
        return () => undefined;
      },
    });
    const m = mac([blockN(0)], () => true);
    const silent: StreamLink = {
      ...m.link,
      send: (f) => (f.type === "data_open" && f.kind === "remote_session" ? (m.opens.push(f as unknown as DataOpen), true) : m.link.send(f)),
    };
    const t = createTransport(silent, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(sessionOpens(m)).toBe(1);
    front = true;
    back?.();
    expect(sessionOpens(m)).toBe(2);
    back?.();
    expect(sessionOpens(m)).toBe(2);
    expect(unansweredAfter(0)).toBe(8_000);
  });

  it("is not opened again by itself for a refusal that cannot change", async () => {
    vi.useFakeTimers();
    const m = mac(
      [blockN(0)],
      () => true,
      () => "outside_folders",
    );
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(m.opens.filter((o) => o.kind === "remote_session")).toHaveLength(1);
  });
});

const sessionOpens = (m: { opens: DataOpen[] }) => m.opens.filter((o) => o.kind === "remote_session").length;

describe("refusals do not hammer a busy relay", () => {
  it("grows 1, 2, 4, 8 s with a cap", () => {
    expect([1, 2, 3, 4, 5, 9].map(reopenAfter)).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
  });

  it("re-opens a busy refusal on 1, 2, 4, 8 s and then every 30 s, not leaving it to the liveness reopen", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const m = mac(
      [blockN(0)],
      () => true,
      () => "busy",
    );
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(40_000);
    // the first open, then 1, 2, 4 and 8 s apart (15 s), then the 30 s one at 45 s
    expect(sessionOpens(m)).toBe(1 + FAST_REFUSAL_TRIES + 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sessionOpens(m)).toBe(1 + FAST_REFUSAL_TRIES + 2);
  });

  it("never re-opens a refusal while the app is in the background", async () => {
    vi.useFakeTimers();
    setForeground({ active: () => false, onActive: () => () => undefined });
    const m = mac(
      [blockN(0)],
      () => true,
      () => "busy",
    );
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(sessionOpens(m)).toBe(1);
  });

  it("never fast-retries offline", async () => {
    vi.useFakeTimers();
    const m = mac(
      [blockN(0)],
      () => true,
      () => "offline",
    );
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(40_000);
    expect(retriesRefusal("offline")).toBe(false);
    expect(sessionOpens(m)).toBe(1);
  });
});

describe("a refusal that will be retried fast is not shown as an error", () => {
  const phases = (m: ReturnType<typeof mac>) => {
    const seen: string[] = [];
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    return { seen, note: () => void (last && seen[seen.length - 1] !== last.phase && seen.push(last.phase)) };
  };

  it("stays loading through a first `failed` and then shows the rows, never an error", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const m = mac(
      [blockN(0)],
      () => true,
      (n) => (n === 1 ? "failed" : undefined),
    );
    const p = phases(m);
    for (let i = 0; i < 40; i++) {
      await vi.advanceTimersByTimeAsync(100);
      root.flush();
      p.note();
    }
    expect(sessionOpens(m)).toBe(2);
    expect(p.seen).not.toContain("error");
    expect(last?.phase).toBe("ready");
    expect(last?.rows.length).toBe(1);
  });

  it("ends in error once FAST_REFUSAL_TRIES retries are spent", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const m = mac(
      [blockN(0)],
      () => true,
      () => "failed",
    );
    const p = phases(m);
    const before: string[] = [];
    for (let i = 0; i < 100; i++) {
      await vi.advanceTimersByTimeAsync(100);
      root.flush();
      p.note();
      if (sessionOpens(m) <= FAST_REFUSAL_TRIES && last) before.push(last.phase);
    }
    expect(before).not.toContain("error");
    expect(sessionOpens(m)).toBe(1 + FAST_REFUSAL_TRIES);
    expect(last?.phase).toBe("error");
  });

  it("shows a refusal that cannot change at once", async () => {
    const m = mac(
      [blockN(0)],
      () => true,
      () => "outside_folders",
    );
    phases(m);
    await settle();
    expect(last?.phase).toBe("error");
  });
});

describe("the anchor walk stops when nobody is waiting for it", () => {
  /** A Mac whose page answers are held until released, so the walk can be ended between two anchors. */
  function slowMac(blocks: Block[]) {
    const m = mac(blocks, () => false);
    const held: (() => void)[] = [];
    const send = m.link.send;
    const link: StreamLink = {
      ...m.link,
      send: (f) => {
        if (f.type === "data_open" && (f as unknown as DataOpen).kind === "remote_page") {
          held.push(() => void send(f));
          return true;
        }
        return send(f);
      },
    };
    return { link, held, pages: m.pages };
  }
  it("asks no further anchor after unmount", async () => {
    const all = Array.from({ length: 300 }, (_, i) => blockN(i, { order: String(i).padStart(8, "0") }));
    const m = slowMac(all);
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await settle();
    last?.loadOlder();
    await settle();
    expect(m.held).toHaveLength(1);
    root.unmount();
    m.held.shift()?.();
    await settle();
    expect(m.held).toHaveLength(0);
    expect(m.pages).toHaveLength(1);
    root = hookRoot();
  });

  it("asks no further anchor after the thread is switched to another session", async () => {
    const all = Array.from({ length: 300 }, (_, i) => blockN(i, { order: String(i).padStart(8, "0") }));
    const m = slowMac(all);
    const t = createTransport(m.link, async () => ({ state: "written" }));
    let key = KEY;
    function Switch() {
      last = useThread(key, { transport: t, live: true });
      return null;
    }
    root.render(createElement(Switch));
    await settle();
    last?.loadOlder();
    await settle();
    expect(m.held).toHaveLength(1);
    key = { hostId: "h1", session: "s2" };
    root.render(createElement(Switch));
    await settle();
    m.held.shift()?.();
    await settle();
    // no second anchor of the first walk's 8 is asked
    expect(m.held).toHaveLength(0);
    expect(m.pages).toHaveLength(1);
  });

  it("makes at most the budget of asks for one action, and not again by itself once every anchor is unplaced", async () => {
    vi.useFakeTimers();
    const all = Array.from({ length: 300 }, (_, i) => blockN(i, { order: String(i).padStart(8, "0") }));
    const m = mac(all, () => false);
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await vi.advanceTimersByTimeAsync(0);
    last?.loadOlder();
    await vi.advanceTimersByTimeAsync(60_000);
    root.flush();
    expect(m.pages).toHaveLength(8);
    expect(last?.olderFailed).toBe(true);
  });
});

describe("a reader up a long session while it works", () => {
  const long = (n: number) => Array.from({ length: n }, (_, i) => blockN(i, { order: String(i).padStart(8, "0") }));
  // the Mac holds more than MAX_BLOCKS: the reader pages up past it, then live frames arrive
  async function pagedDeep() {
    const all = long(2000);
    const m = mac(all.slice(0, 1900), () => true);
    const t = createTransport(m.link, async () => ({ state: "written" }));
    root.render(createElement(Probe, { transport: t }));
    await settle();
    for (let i = 0; i < 8 && last?.hasOlder; i++) {
      last?.loadOlder();
      await settle();
    }
    return { all, m };
  }

  it("keeps the older history it holds when a live frame arrives, and asks no page again for it", async () => {
    const { all, m } = await pagedDeep();
    const held = last?.rows.length ?? 0;
    expect(held).toBeGreaterThan(1500);
    const asked = m.pages.length;
    const first = last?.rows[0]?.id;
    for (let k = 0; k < 5; k++) {
      m.live([all[1900 + k] as Block], 2 + k);
      await settle();
    }
    expect(last?.rows.length).toBeGreaterThanOrEqual(held);
    expect(last?.rows[0]?.id).toBe(first);
    expect(m.pages.length).toBe(asked);
  });

  it("lets the oldest go on return to the bottom", async () => {
    const { all, m } = await pagedDeep();
    m.live([all[1900] as Block], 2);
    await settle();
    expect(last?.rows.length).toBeGreaterThan(1500);
    last?.trimToTail();
    await settle();
    expect(last?.rows.length).toBe(1500);
    expect(last?.hasOlder).toBe(true);
    // and a live frame at the bottom trims as before
    m.live([all[1901] as Block], 3);
    await settle();
    expect(last?.rows.length).toBe(1500);
  });
});
