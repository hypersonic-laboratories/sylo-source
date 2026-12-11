// Remote while another tab is in front: its layout stays mounted under the tab, but nothing it draws is on show, so the source's pushes do not reach a
// subscriber of the store (no render in any tree), and the latest state is published once when Remote comes back. The reads that cost the main chat
// frames (the open session's thread, the list) already rest; this holds the pushes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListKept } from "./listKept";
import type { Session } from "./model";
import type { CodeSource, ReadAnswer, Snapshot } from "./source";
import { resetCode, setForeground, useCode } from "./store";

vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

const KEY = "11111111-1111-4111-8111-111111111111";
const own = (title: string): Session => ({
  key: KEY,
  hostId: "h1",
  run: undefined,
  session: KEY,
  folder: "~/a",
  title,
  state: "working",
  at: 1,
  harness: "claude",
});

function host() {
  let snap: Snapshot = { hosts: [], sessions: [own("one")], asks: [], loaded: true, unavailable: false };
  const listeners = new Set<() => void>();
  const reads: number[] = [];
  const source = {
    kind: "live",
    snapshot: () => snap,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: () => Promise.resolve(),
    dispose: () => {},
    models: () => Promise.resolve(undefined),
    answer: () => Promise.resolve({ ok: true }),
    takesFollow: () => false,
    read: () => {
      reads.push(Date.now());
      return Promise.resolve({ lines: [], cursor: 0, state: "working", more: false } as ReadAnswer);
    },
  } as unknown as CodeSource;
  /** The computer says something new of the session (a title, a state): one push. */
  const push = (title: string) => {
    snap = { ...snap, sessions: [own(title)] };
    for (const l of [...listeners]) l();
  };
  return { source, push, reads };
}

/** An app in front or not, and what runs when it comes back. */
function front() {
  let active = true;
  const back = new Set<() => void>();
  setForeground({
    active: () => active,
    onActive: (listener) => {
      back.add(listener);
      return () => back.delete(listener);
    },
  });
  return {
    leave: () => {
      active = false;
    },
    come: () => {
      active = true;
      for (const l of [...back]) l();
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  setForeground(undefined);
  useListKept.getState().clear();
  vi.useRealTimers();
});

describe("Remote behind another tab", () => {
  it("does not tell a subscriber of any push while it is hidden", async () => {
    const app = front();
    const { source, push } = host();
    useCode.getState().attach(source);
    useCode.getState().open(KEY);
    await vi.advanceTimersByTimeAsync(1000);
    const calls = vi.fn();
    const stop = useCode.subscribe(calls);
    app.leave();
    for (let i = 0; i < 10; i++) push(`title ${i}`);
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    expect(calls).not.toHaveBeenCalled();
    expect(useCode.getState().snapshot.sessions[0]?.title).toBe("one");
  });

  it("publishes the latest state once when Remote comes back, with every push it missed in it", async () => {
    const app = front();
    const { source, push } = host();
    useCode.getState().attach(source);
    useCode.getState().open(KEY);
    await vi.advanceTimersByTimeAsync(1000);
    app.leave();
    for (let i = 0; i < 10; i++) push(`title ${i}`);
    const seen: string[] = [];
    const stop = useCode.subscribe((now, before) => {
      if (now.snapshot !== before.snapshot) seen.push(now.snapshot.sessions[0]?.title ?? "");
    });
    app.come();
    stop();
    expect(seen).toEqual(["title 9"]);
    expect(useCode.getState().snapshot.sessions[0]?.title).toBe("title 9");
  });

  it("asks the open session nothing for a push that came while hidden, and reads it once on return", async () => {
    const app = front();
    const { source, push, reads } = host();
    useCode.getState().attach(source);
    useCode.getState().open(KEY);
    await vi.advanceTimersByTimeAsync(1000);
    const before = reads.length;
    app.leave();
    for (let i = 0; i < 5; i++) push(`title ${i}`);
    await vi.advanceTimersByTimeAsync(500);
    expect(reads.length).toBe(before);
    app.come();
    await vi.advanceTimersByTimeAsync(500);
    expect(reads.length - before).toBeLessThanOrEqual(2);
    expect(reads.length).toBeGreaterThan(before);
  });

  it("publishes a push that comes while in front at once, as ever", async () => {
    front();
    const { source, push } = host();
    useCode.getState().attach(source);
    await vi.advanceTimersByTimeAsync(10);
    push("now");
    expect(useCode.getState().snapshot.sessions[0]?.title).toBe("now");
  });

  it("holds nothing after a push comes back to a source that is gone", async () => {
    const app = front();
    const { source, push } = host();
    useCode.getState().attach(source);
    app.leave();
    push("lost");
    useCode.getState().detach();
    app.come();
    expect(useCode.getState().snapshot.sessions.length).toBe(0);
  });
});
