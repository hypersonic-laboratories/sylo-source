import { describe, expect, it, vi } from "vitest";

import { createWait, held, release, type WaitWhy, waitFor, waitStart } from "./threadWait";

const logs = () => {
  const seen: Array<[WaitWhy, string | undefined]> = [];
  return { seen, log: (why: WaitWhy, key: string | undefined) => void seen.push([why, key]) };
};

describe("Remote's one wait layer", () => {
  it("stands from the first state when the address opens a thread, and not for the settings page", () => {
    expect(held(waitStart(true))).toBe(true);
    expect(held(waitStart(false))).toBe(false);
  });

  it("is taken down once, by the thread's own release, and a released session never brings it back", () => {
    const { seen, log } = logs();
    const w = createWait(true, log);
    w.waitFor("a");
    expect(held(w.get())).toBe(true);
    w.release("a", "drawn");
    expect(held(w.get())).toBe(false);
    w.release("a", "drawn");
    w.waitFor("a");
    expect(held(w.get())).toBe(false);
    expect(seen).toEqual([["drawn", "a"]]);
  });

  it("a release of another key never lowers it, and the child's release that comes before its parent publishes the session is honoured when it does", () => {
    const { seen, log } = logs();
    const w = createWait(true, log);
    w.release("a", "nothing");
    expect(held(w.get())).toBe(true);
    w.waitFor("a");
    expect(held(w.get())).toBe(false);
    expect(seen).toEqual([["nothing", "a"]]);
    const v = createWait(true, log);
    v.waitFor("b");
    v.release("zzz", "drawn");
    expect(held(v.get())).toBe(true);
  });

  it("goes up again only for the person's own switch to a session not yet released, in a new episode", () => {
    const w = createWait(true, () => {});
    w.waitFor("a");
    w.release("a", "drawn");
    w.waitFor("b");
    expect(held(w.get())).toBe(true);
    expect(w.get().episode).toBe(1);
    w.release("b", "drawn");
    w.waitFor("a");
    expect(held(w.get())).toBe(false);
  });

  it("goes up for the first session switched to when none was published before (a direct visit to settings or a new session, or a cap before the list)", () => {
    const w = createWait(false, () => {});
    expect(held(w.get())).toBe(false);
    w.waitFor("a");
    expect(held(w.get())).toBe(true);
    expect(w.get().episode).toBe(1);
  });

  it("a navigation the app makes never raises it: the destination is released first, or the next one published is", () => {
    const w = createWait(true, () => {});
    w.waitFor("new");
    w.release("new", "nothing");
    w.release("started", "nothing");
    w.waitFor("started");
    expect(held(w.get())).toBe(false);
    const q = createWait(true, () => {});
    q.waitFor("a");
    q.release("a", "drawn");
    q.quiet();
    q.waitFor("newest");
    expect(held(q.get())).toBe(false);
    q.waitFor("a");
    q.waitFor("other");
    expect(held(q.get())).toBe(true);
  });

  it("a person's move to a page that is not a thread (settings, a new session) lowers it in that step and releases the session for the visit", () => {
    const w = createWait(true, () => {});
    w.waitFor("a");
    w.leave();
    expect(held(w.get())).toBe(false);
    expect(w.get().released).toContain("a");
    w.waitFor("a");
    expect(held(w.get())).toBe(false);
  });

  it("the cap releases the session on show and says so; a cap that finds the layer down says nothing", () => {
    const { seen, log } = logs();
    const w = createWait(true, log);
    w.waitFor("a");
    w.cap();
    expect(held(w.get())).toBe(false);
    expect(w.get().released).toEqual(["a"]);
    w.cap();
    expect(seen).toEqual([["cap", "a"]]);
  });

  it("the pure steps: waitFor and release keep the state unchanged when nothing changes", () => {
    const s = waitFor(waitStart(true), "a");
    expect(waitFor(s, "a")).toBe(s);
    expect(release(s, "other").standing).toBe(true);
  });

  it("tells its listeners on a change only", () => {
    const w = createWait(true, () => {});
    const l = vi.fn();
    w.subscribe(l);
    w.waitFor("a");
    w.waitFor("a");
    expect(l).toHaveBeenCalledTimes(1);
  });
});
