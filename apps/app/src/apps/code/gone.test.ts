// "That session isn't here" is said only when the computer's own list has answered without the session; a gap, a re-key or a computer away holds the canvas.
import { describe, expect, it, vi } from "vitest";

const held = vi.hoisted(() => ({ list: [] as unknown[], listeners: new Set<() => void>() }));

vi.mock("./data/sessions", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (l: () => void) => (held.listeners.add(l), () => held.listeners.delete(l));
  // the store's state is its list here: `sessionsOf` gives it back, and a selector is read again when it changes
  return {
    sessionsOf: (list: unknown[]) => list,
    useSessions: <T>(select: (list: unknown[]) => T) => useSyncExternalStore(subscribe, () => select(held.list)),
  };
});
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { answeredWithout } from "./gone";
import type { Host, Session } from "./model";
import type { Snapshot } from "./source";

const host = (over: Partial<Host> = {}): Host => ({ id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }], ...over });
const session = (over: Partial<Session> = {}): Session => ({
  key: "r1",
  hostId: "h1",
  run: "r1",
  session: "11111111-2222-4333-8444-555555555555",
  folder: "~/x",
  title: "x",
  state: "working",
  at: 1,
  harness: "claude",
  ...over,
});
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  hosts: [host()],
  sessions: [],
  asks: [],
  loaded: true,
  unavailable: false,
  ...over,
});

describe("whether the computer has answered without a session", () => {
  it("is so only for the computer's own answer that names it under no name", () => {
    expect(answeredWithout(snap(), false, "r1", "h1")).toBe(true);
  });

  it("is not while the list has not come, is a kept picture, or cannot be had", () => {
    expect(answeredWithout(snap({ loaded: false }), false, "r1", "h1")).toBe(false);
    expect(answeredWithout(snap(), true, "r1", "h1")).toBe(false);
    expect(answeredWithout(snap({ unavailable: true }), false, "r1", "h1")).toBe(false);
  });

  it("is not for a session the list names by its run or its session id under another key (a re-key)", () => {
    expect(answeredWithout(snap({ sessions: [session({ key: "11111111-2222-4333-8444-555555555555", run: "r1" })] }), false, "r1", "h1")).toBe(false);
    expect(answeredWithout(snap({ sessions: [session()] }), false, "11111111-2222-4333-8444-555555555555", "h1")).toBe(false);
  });

  it("is not while its computer is away or not heard from yet", () => {
    expect(answeredWithout(snap({ hosts: [host({ away: "no_answer" })] }), false, "r1", "h1")).toBe(false);
    expect(answeredWithout(snap({ hosts: [host({ online: false })] }), false, "r1", "h1")).toBe(false);
    expect(answeredWithout(snap({ hosts: [host({ unheard: true })] }), false, "r1", "h1")).toBe(false);
    // one no longer linked has said all it will
    expect(answeredWithout(snap({ hosts: [] }), false, "r1", "h1")).toBe(true);
  });
});

describe("the wait before a session is called gone", () => {
  it("starts again for each stretch without it: a wait that ran out for an earlier one never shows the notice for a frame of the next", async () => {
    vi.useFakeTimers();
    const [{ hookRoot }, { createElement }, store, gone] = await Promise.all([
      import("@/fx/test-hook-root"),
      import("react"),
      import("./store"),
      import("./gone"),
    ]);
    const seen: boolean[] = [];
    function Probe({ k }: { k: string }) {
      seen.push(gone.useGone(k, false));
      return null;
    }
    const setList = (sessions: Session[]) => {
      held.list = sessions;
      for (const l of held.listeners) l();
      store.useCode.setState({ snapshot: snap({ sessions }) });
    };
    setList([]);
    const root = hookRoot();
    root.render(createElement(Probe, { k: "r1" }));
    expect(seen.at(-1)).toBe(false);
    vi.advanceTimersByTime(gone.goneWait.ms);
    root.flush();
    expect(seen.at(-1)).toBe(true);
    // named again, then left out again: the first frame of the new stretch is not "gone"
    setList([session()]);
    root.flush();
    seen.length = 0;
    setList([]);
    root.flush();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((each) => each === false)).toBe(true);
    // another session opened in the same thread, missing too: its first frames are its own wait, not the last one's notice
    vi.advanceTimersByTime(gone.goneWait.ms);
    root.flush();
    expect(seen.at(-1)).toBe(true);
    seen.length = 0;
    root.render(createElement(Probe, { k: "r2" }));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((each) => each === false)).toBe(true);
    root.unmount();
    vi.useRealTimers();
  });
});
