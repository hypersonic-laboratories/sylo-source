/**
 * A thread that holds rows keeps reading after a refusal, whatever the refusals are, and a send made meanwhile is not touched by it. The link answers like the edge: a
 * refusal ends its channel (nothing more arrives on it), and a live connection's pings keep the 45 s liveness from ever firing.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { setForeground } from "../store";
import { closeCodeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac } from "./fixture";
import { resetOutboxes } from "./outboxes";
import { fakeSealer, memoryShelf } from "./test-rig";
import { bindTransport, createTransport, type StreamLink } from "./transport";
import { sendTo, type ThreadState, useThread } from "./useThread";
import type { DataFrame } from "./wire";

const KEY = { hostId: "h1", session: "s1" };
const ID = "h1.s1";

function rig() {
  const mac = createFakeMac({ blocks: Array.from({ length: 6 }, (_, i) => blockN(i)) });
  const listeners = new Set<(f: DataFrame) => void>();
  const dead = new Set<number>();
  const state = { refuse: 0, code: "busy", opened: 0 };
  const refuseChan = (chan: number, code: string) => {
    dead.add(chan);
    queueMicrotask(() => {
      for (const l of [...listeners]) l({ type: "data_refused", chan, code } as DataFrame);
    });
  };
  const link: StreamLink = {
    ...mac.link,
    // a refused channel is gone: later pushes on it never arrive
    onFrame: (l) => {
      const wrapped = (f: DataFrame) => {
        if ("chan" in f && dead.has(f.chan as number) && f.type !== "data_refused") return;
        l(f);
      };
      listeners.add(wrapped);
      const off = mac.link.onFrame(wrapped);
      return () => {
        listeners.delete(wrapped);
        off();
      };
    },
    send: (f) => {
      if (f.type === "data_open" && f.kind === "remote_session") state.opened += 1;
      if (f.type === "data_open" && f.kind === "remote_session" && state.refuse > 0) {
        state.refuse -= 1;
        refuseChan(f.chan as number, state.code);
        return true;
      }
      return mac.link.send(f);
    },
    heardAt: () => Date.now() - 1000,
  };
  const refuseNow = (code: string) => refuseChan(mac.opens.filter((o) => o.kind === "remote_session").at(-1)?.chan as number, code);
  return { mac, link, state, refuseNow, sessionOpens: () => state.opened };
}

let root: HookRoot;
let last: ThreadState | undefined;
const samples: { t: number; note: string | undefined }[] = [];
function Probe({ transport, hostOnline }: { transport: ReturnType<typeof createTransport>; hostOnline?: boolean }) {
  last = useThread(KEY, { transport, live: true, hostOnline, allow: async () => true });
  return null;
}
const tick = async (ms: number, each?: () => void) => {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    root.flush();
    each?.();
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  resetOutboxes();
  bindTransport(undefined);
  samples.length = 0;
  root = hookRoot();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setForeground(undefined);
  root.unmount();
  closeCodeCache(true);
});

describe("a thread with rows after refusals", () => {
  it("draws the reply that came while the reads were refused for 12 s, and a send made meanwhile goes through", async () => {
    const r = rig();
    const t = createTransport(r.link, r.mac.sendVia);
    root.render(createElement(Probe, { transport: t }));
    await tick(200);
    expect(last?.rows.length).toBe(6);
    // the session's reads are refused from here for 12 s (the next opens are refused)
    r.state.refuse = 100;
    r.refuseNow("busy");
    const at0 = Date.now();
    const sent = new Set<string>();
    let sentKey: string | undefined;
    const unfair: string[] = [];
    let ended = false;
    await tick(12_100, () => {
      const t0 = Date.now() - at0;
      samples.push({ t: t0, note: last?.refusal?.code });
      if (t0 >= 1000 && sentKey === undefined) sentKey = sendTo(ID, KEY, "hello there");
      const row = last?.rows.find((x) => x.kind === "user" && x.text === "hello there");
      if (row?.kind === "user" && (row.failed || row.doubt)) unfair.push(`${t0}`);
      if (t0 >= 12_000 && !ended) {
        ended = true;
        r.state.refuse = 0;
        r.mac.push(blockN(7, { text: "the reply" }));
      }
    });
    await tick(5000, () => {
      const row = last?.rows.find((x) => x.kind === "user" && x.text === "hello there");
      if (row?.kind === "user" && (row.failed || row.doubt)) unfair.push("late");
    });
    sent.add(sentKey ?? "");
    expect(unfair).toEqual([]);
    expect(last?.rows.some((x) => JSON.stringify(x).includes("the reply"))).toBe(true);
    expect(last?.rows.some((x) => x.kind === "user" && x.text === "hello there" && !x.pending)).toBe(true);
    // no note for the first three tries (about 7 s), none after the reply
    expect(samples.filter((s) => s.t < 6_900 && s.note !== undefined)).toEqual([]);
    expect(samples.some((s) => s.note === "busy")).toBe(true);
    expect(last?.refusal).toBeUndefined();
    expect(last?.phase).toBe("ready");
  });

  it("is read again after six refusals on a live connection, though nothing else would ask", async () => {
    const r = rig();
    const t = createTransport(r.link, r.mac.sendVia);
    root.render(createElement(Probe, { transport: t }));
    await tick(200);
    r.state.refuse = 5;
    r.refuseNow("busy");
    r.mac.push(blockN(7, { text: "newer" }));
    await tick(120_000);
    expect(r.sessionOpens()).toBe(7);
    expect(last?.rows.some((x) => JSON.stringify(x).includes("newer"))).toBe(true);
    expect(last?.refusal).toBeUndefined();
  });

  it("goes on at the slow pace while the refusal lasts", async () => {
    const r = rig();
    const t = createTransport(r.link, r.mac.sendVia);
    root.render(createElement(Probe, { transport: t }));
    await tick(200);
    r.state.refuse = 1000;
    r.state.code = "failed";
    r.refuseNow("failed");
    await tick(200_000);
    // 1, 2, 4, 8 s, then 30 s apart: still asking after three minutes
    expect(r.sessionOpens()).toBeGreaterThan(8);
    expect(last?.refusal?.code).toBe("failed");
  });

  it("opens a cold thread after a transient offline refusal while its host stays online", async () => {
    const r = rig();
    r.state.refuse = 1;
    r.state.code = "offline";
    const t = createTransport(r.link, r.mac.sendVia);
    root.render(createElement(Probe, { transport: t, hostOnline: true }));
    await tick(200);
    expect(last?.refusal).toBeUndefined();
    await tick(1500);
    expect(r.sessionOpens()).toBe(2);
    expect(last?.rows.length).toBe(6);
    expect(last?.phase).toBe("ready");
  });

  it("asks once when the app comes back to the front after the computer was off, though the thread holds rows", async () => {
    const front = true;
    let back: (() => void) | undefined;
    setForeground({
      active: () => front,
      onActive: (l) => {
        back = l;
        return () => undefined;
      },
    });
    const r = rig();
    const t = createTransport(r.link, r.mac.sendVia);
    root.render(createElement(Probe, { transport: t }));
    await tick(200);
    r.refuseNow("offline");
    r.mac.push(blockN(7, { text: "while away" }));
    await tick(60_000);
    expect(r.sessionOpens()).toBe(1);
    expect(last?.refusal?.code).toBe("offline");
    back?.();
    await tick(500);
    expect(r.sessionOpens()).toBe(2);
    expect(last?.rows.some((x) => JSON.stringify(x).includes("while away"))).toBe(true);
    expect(last?.refusal).toBeUndefined();
  });

  it("does not retry a refusal that waits on the person, and keeps its note without promising to try again", async () => {
    const r = rig();
    const t = createTransport(r.link, r.mac.sendVia);
    root.render(createElement(Probe, { transport: t }));
    await tick(200);
    r.refuseNow("denied");
    await tick(120_000);
    expect(r.sessionOpens()).toBe(1);
    expect(last?.refusal?.code).toBe("denied");
  });
});
