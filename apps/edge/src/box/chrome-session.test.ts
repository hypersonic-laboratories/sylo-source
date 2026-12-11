// The session record of a paired Chrome (chrome-session.ts): the decision at an admission, and the record's own operations. All of it is synchronous.
import { describe, expect, it } from "vitest";
import { type ChromeSession, ChromeSessions, decide, MAX_WHYS, wireReason } from "./chrome-session.ts";
import type { Kept } from "./life.ts";

const HOST = "chrome-a";
const V1 = `c${"1".repeat(16)}`;
const V2 = `c${"2".repeat(16)}`;
const V3 = `c${"3".repeat(16)}`;

function memory(): Kept {
  const map = new Map<string, unknown>();
  return { get: (key) => map.get(key), put: (key, value) => void map.set(key, structuredClone(value)), delete: (key) => map.delete(key) };
}

function record(over: Partial<ChromeSession> = {}): ChromeSession {
  return { start: "s1", calls: true, resumes: true, minor: 53, views: {}, windows: {}, ...over };
}

const input = (over: Partial<Parameters<typeof decide>[1]> = {}) => ({
  start: "s1",
  calls: true,
  resumes: true,
  listed: [] as string[] | undefined,
  now: 1000,
  ...over,
});

describe("the decision at an admission", () => {
  it("resumes the same worker: the views it lists that the record has are kept, what it lists that the record lacks is nobody's, and what it no longer lists is over", () => {
    const prev = record({
      views: { [V1]: { runId: "r1", holder: "person", window: "w2", phoneAway: 7 }, [V2]: { runId: "r2", holder: "sylo" } },
    });
    const { next, admission } = decide(prev, input({ listed: [V1, V3], calls: false }));
    expect(admission).toEqual({ resumed: true, keep: [V1], gone: [{ id: V2, view: { runId: "r2", holder: "sylo" }, why: "expired" }] });
    expect(Object.keys(next.views)).toEqual([V1]);
    // (the lease keeps whatever it was: the admission only says who is back)
    expect(next.views[V1]).toEqual({ runId: "r1", holder: "person", window: "w2", phoneAway: 7 });
    expect(next.calls).toBe(false);
    expect(next.minor).toBe(53);
  });

  it("ends the views of a new worker start with no call to the old one, and carries only the windows it lists and the minor", () => {
    const prev = record({
      views: { [V1]: { runId: "r1", holder: "person" } },
      windows: { a: { window: null }, b: { window: "w2" } },
      firstGone: true,
    });
    const { next, admission } = decide(prev, input({ start: "s2", listed: [V1], windows: ["w1"] }));
    expect(admission).toEqual({ resumed: false, keep: [], gone: [{ id: V1, view: { runId: "r1", holder: "person" }, why: "chrome_exit" }] });
    expect(next).toMatchObject({ start: "s2", minor: 53, windows: { a: { window: null } }, views: {} });
    expect(next.firstGone).toBeUndefined();
    expect(next.whys?.at(-1)).toMatchObject({ view: V1, why: "chrome_exit" });
  });

  it("drops a claim an earlier edge marked ended: it is no claim, and the desired state leaves its window out", () => {
    const prev = record({ windows: { a: { window: null }, b: { window: "w2", run: "ended" } as never } });
    expect(decide(prev, input()).next.windows).toEqual({ a: { window: null } });
  });

  it("S2: a new worker that lists no windows has none to hold the claims: they are dropped with the old one", () => {
    const prev = record({ windows: { a: { window: null }, b: { window: "w2" } } });
    expect(decide(prev, input({ start: "s2" })).next.windows).toEqual({});
    // the same worker that lists none is let alone, as an extension that does not say
    expect(decide(prev, input()).next.windows).toEqual(prev.windows);
    // a new worker that lists its windows keeps the live claims for `Windows.reconcile` to filter by that list
    expect(decide(prev, input({ start: "s2", windows: ["w1", "w2"] })).next.windows).toEqual(prev.windows);
    // and only the claims of the windows it lists
    expect(decide(prev, input({ start: "s2", windows: ["w1"] })).next.windows).toEqual({ a: { window: null } });
  });

  it("keeps the views an extension that does not resume lists under the same worker, as its views paused through a blink before, and tells it nothing resumed", () => {
    const prev = record({ views: { [V1]: { runId: "r1", holder: "sylo" } }, windows: { a: { window: "w2" } }, firstGone: true });
    const { next, admission } = decide(prev, input({ resumes: false, listed: [V1] }));
    expect(admission).toMatchObject({ resumed: false, keep: [V1], gone: [] });
    expect(Object.keys(next.views)).toEqual([V1]);
    expect(next.resumes).toBeUndefined();
    // the same worker keeps its windows and the mark that its first is gone
    expect(next.windows).toEqual({ a: { window: "w2" } });
    expect(next.firstGone).toBe(true);
  });

  it("makes a record for a Chrome with none", () => {
    const { next, admission } = decide(undefined, input({ listed: [V1] }));
    expect(admission).toEqual({ resumed: false, keep: [], gone: [] });
    expect(next).toMatchObject({ start: "s1", views: {}, windows: {} });
  });
});

describe("the sessions of the paired Chromes", () => {
  it("writes the record at admission and lists its hosts, and forgets a link that is over", () => {
    const sessions = new ChromeSessions(memory());
    sessions.admit(HOST, input());
    sessions.admit("chrome-b", input({ start: "s9" }));
    expect(sessions.hosts()).toEqual([HOST, "chrome-b"]);
    expect(sessions.worker(HOST)).toEqual({ start: "s1", calls: true });
    expect(sessions.resumes(HOST)).toBe(true);
    sessions.forget(HOST);
    expect(sessions.get(HOST)).toBeUndefined();
    expect(sessions.hosts()).toEqual(["chrome-b"]);
  });

  it("keeps a view's holder, shape and since when its phone and its Chrome are away (the earliest), and remembers why it ended", () => {
    const sessions = new ChromeSessions(memory());
    sessions.admit(HOST, input());
    sessions.openView(HOST, V1, { runId: "r1", window: "w2", holder: "sylo" });
    sessions.holder(HOST, V1, "person");
    sessions.shape(HOST, V1, "390x844");
    sessions.phoneAway(HOST, V1, 77);
    sessions.phoneAway(HOST, V1, 99);
    sessions.chromeAway(HOST, "s1", 88);
    // (another worker's start says nothing of this record)
    sessions.chromeAway(HOST, "s9", 5);
    expect(sessions.get(HOST)?.views[V1]).toEqual({ runId: "r1", window: "w2", holder: "person", shape: "390x844", phoneAway: 77, chromeAway: 88 });
    expect(sessions.leaseOf("r1")).toEqual({ host: HOST, id: V1, view: expect.objectContaining({ holder: "person" }) });
    expect(sessions.desired(HOST)).toMatchObject({ views: [{ id: V1, holder: "person", shape: "390x844" }], windows: [] });
    sessions.phoneAway(HOST, V1, undefined);
    sessions.chromeAway(HOST, "s1", undefined);
    expect(sessions.get(HOST)?.views[V1]).toEqual({ runId: "r1", window: "w2", holder: "person", shape: "390x844" });
    sessions.end(HOST, V1, "window_gone", 900);
    expect(sessions.get(HOST)?.views).toEqual({});
    expect(sessions.leaseOf("r1")).toBeUndefined();
    expect(sessions.whyEnded(HOST, V1)).toBe("window_gone");
    // a change to a view the record lacks is nothing
    sessions.holder(HOST, V2, "person");
    expect(sessions.get(HOST)?.views).toEqual({});
  });

  it("writes a take as every other view's loss in a Chrome that holds one view, and only its own window's in one that holds per window", () => {
    const sessions = new ChromeSessions(memory());
    sessions.admit(HOST, input());
    sessions.openView(HOST, V1, { runId: "r1", holder: "sylo" });
    sessions.openView(HOST, V2, { runId: "r2", window: "w2", holder: "sylo" });
    sessions.openView(HOST, V3, { runId: "r1", holder: "sylo" });
    const heldNow = (): (string | undefined)[] => [V1, V2, V3].map((id) => sessions.get(HOST)?.views[id]?.holder);
    sessions.holder(HOST, V1, "person", true);
    sessions.holder(HOST, V2, "person", true);
    expect(heldNow()).toEqual(["person", "person", "sylo"]);
    // another view of the first window (opened on none) takes it: that window's holder alone changes
    sessions.holder(HOST, V3, "person", true);
    expect(heldNow()).toEqual(["sylo", "person", "person"]);
    // a Chrome that holds one view at a time: the take is every other view's loss
    sessions.holder(HOST, V1, "person");
    expect(heldNow()).toEqual(["person", "sylo", "sylo"]);
  });

  it("says the desired windows from the live claims, the first window as w1, and only those the browser lists when it says", () => {
    const sessions = new ChromeSessions(memory());
    sessions.admit(HOST, input());
    sessions.windows(() => HOST).write({ start: "s1", windows: { a: { window: null }, b: { window: "w3" } } });
    expect(sessions.desired(HOST).windows).toEqual(["w1", "w3"]);
    expect(sessions.desired(HOST, ["w3"]).windows).toEqual(["w3"]);
    expect(sessions.desired("nobody")).toEqual({ views: [], windows: [] });
  });

  it("lists the windows whose live task asks for the person, never an ended claim, and leaves the member out when it cannot tell", () => {
    const waiting = new Map<string, boolean | undefined>([
      ["a", false],
      ["b", true],
      ["c", true],
    ]);
    const sessions = new ChromeSessions(memory(), { asking: (runId) => waiting.get(runId) });
    sessions.admit(HOST, input());
    sessions.windows(() => HOST).write({ start: "s1", windows: { a: { window: null }, b: { window: "w3" }, c: { window: "w2" } } });
    expect(sessions.desired(HOST).asking).toEqual(["w2", "w3"]);
    // Only the windows the browser lists can be asked of.
    expect(sessions.desired(HOST, ["w3"]).asking).toEqual(["w3"]);
    // Nobody asks: a present, empty list is the edge's word that the asks are over.
    waiting.set("b", false);
    waiting.set("c", false);
    expect(sessions.desired(HOST).asking).toEqual([]);
    // A run it cannot tell about yet: no word at all, which is never read as "not asking".
    waiting.set("b", undefined);
    expect(sessions.desired(HOST)).not.toHaveProperty("asking");
    // An edge given no way to tell says none.
    const blind = new ChromeSessions(memory());
    blind.admit(HOST, input());
    blind.windows(() => HOST).write({ start: "s1", windows: { b: { window: "w3" } } });
    expect(blind.desired(HOST)).not.toHaveProperty("asking");
  });

  it("tells a change of asks once: a state already told, at an admission or on its own, counts, and an unchanged recompute tells nothing", () => {
    const waiting = new Map<string, boolean | undefined>([["b", false]]);
    const sessions = new ChromeSessions(memory(), { asking: (runId) => waiting.get(runId) });
    sessions.admit(HOST, input());
    sessions.windows(() => HOST).write({ start: "s1", windows: { b: { window: "w3" } } });
    // Never told any word on it: the first state that can say is owed, even "nobody".
    expect(sessions.asksChanged(HOST)).toBe(true);
    sessions.desired(HOST);
    expect(sessions.asksChanged(HOST)).toBe(false);
    waiting.set("b", true);
    expect(sessions.asksChanged(HOST)).toBe(true);
    // Any state the Chrome is told carries the asks, so the next look finds nothing new.
    sessions.desired(HOST);
    expect(sessions.asksChanged(HOST)).toBe(false);
    waiting.set("b", false);
    expect(sessions.asksChanged(HOST)).toBe(true);
    sessions.desired(HOST);
    expect(sessions.asksChanged(HOST)).toBe(false);
    // Cannot tell: nothing to say, and a state sent meanwhile says none, so the first that can say is owed again.
    waiting.set("b", undefined);
    expect(sessions.asksChanged(HOST)).toBe(false);
    sessions.desired(HOST);
    waiting.set("b", false);
    expect(sessions.asksChanged(HOST)).toBe(true);
  });

  it("remembers the last reasons only", () => {
    const sessions = new ChromeSessions(memory());
    sessions.admit(HOST, input());
    for (let at = 0; at < MAX_WHYS + 5; at++) {
      const id = `c${String(at).padStart(16, "0")}`;
      sessions.openView(HOST, id, { runId: "r1", holder: "sylo" });
      sessions.end(HOST, id, "person", at);
    }
    expect(sessions.get(HOST)?.whys).toHaveLength(MAX_WHYS);
    expect(sessions.get(HOST)?.whys?.at(-1)?.at).toBe(MAX_WHYS + 4);
  });

  it("serves the windows of one Chrome to Windows, and none for a Chrome with no record", () => {
    const sessions = new ChromeSessions(memory());
    const store = sessions.windows(() => HOST);
    expect(store.read()).toBeUndefined();
    sessions.admit(HOST, input());
    expect(store.read()).toEqual({ start: "s1", windows: {} });
    store.write({ start: "s1", windows: { r1: { window: null } }, firstGone: true });
    expect(sessions.get(HOST)?.windows).toEqual({ r1: { window: null } });
    expect(sessions.get(HOST)?.firstGone).toBe(true);
    store.write(undefined);
    expect(sessions.get(HOST)?.windows).toEqual({});
    expect(sessions.get(HOST)?.firstGone).toBeUndefined();
  });

  it("says the reason of an end the way the client protocol has it, and downgrades the two it may not have yet", () => {
    expect(wireReason("person")).toBe("closed");
    expect(wireReason("expired")).toBe("expired");
    expect(wireReason("task_ended")).toBe("ended");
    expect(["ended", "window_gone"]).toContain(wireReason("window_gone"));
    expect(["expired", "chrome_exit"]).toContain(wireReason("chrome_exit"));
  });
});

describe("what the record keeps, and for how long (N1)", () => {
  it("forgets the record of a Chrome that has not been admitted for thirty days, and never the one being admitted", () => {
    const sessions = new ChromeSessions(memory());
    sessions.admit("old", { start: "s1", calls: true, resumes: true, listed: [], now: 0 });
    sessions.admit("recent", { start: "s1", calls: true, resumes: true, listed: [], now: 20 * 86_400_000 });
    sessions.admit(HOST, { start: "s1", calls: true, resumes: true, listed: [], now: 31 * 86_400_000 });
    expect(sessions.hosts()).toEqual(["recent", HOST]);
    sessions.admit("recent", { start: "s1", calls: true, resumes: true, listed: [], now: 62 * 86_400_000 });
    expect(sessions.hosts()).toEqual(["recent"]);
  });

  it("keeps at most thirty-two records, dropping the one admitted longest ago", () => {
    const sessions = new ChromeSessions(memory());
    for (let each = 0; each < 40; each++) {
      sessions.admit(`h${each}`, { start: "s1", calls: true, resumes: true, listed: [], now: each * 1000 });
    }
    expect(sessions.hosts()).toHaveLength(32);
    expect(sessions.get("h0")).toBeUndefined();
    expect(sessions.get("h39")).toBeDefined();
  });

  it("refuses a claim it has no record to keep (N3), never losing it quietly", () => {
    const sessions = new ChromeSessions(memory());
    const store = sessions.windows(() => HOST);
    expect(() => store.write({ start: "s1", windows: { r1: { window: null } } })).toThrow();
    expect(() => store.write({ start: "s1", windows: {} })).not.toThrow();
    const unbound = sessions.windows(() => undefined);
    expect(() => unbound.write({ start: "s1", windows: { r1: { window: null } } })).toThrow();
  });

  it("keeps the first reason a view ended for", () => {
    const sessions = new ChromeSessions(memory());
    sessions.admit(HOST, { start: "s1", calls: true, resumes: true, listed: [], now: 0 });
    sessions.openView(HOST, V1, { runId: "r1", holder: "sylo" });
    sessions.end(HOST, V1, "window_gone", 10);
    sessions.openView(HOST, V1, { runId: "r1", holder: "sylo" });
    sessions.end(HOST, V1, "expired", 20);
    expect(sessions.whyEnded(HOST, V1)).toBe("window_gone");
  });
});
