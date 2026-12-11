// The sessions store tells its readers once for a frame, and not at all for a frame that says what is held: a return to a working session is a run of those.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));
// the history entries (./historyEntry) read the platform: Node cannot parse react-native, and none is pushed off the web
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import type { Session } from "../model";
import { listWhileUnseen, resetSessions, sessionsOf, useSessions } from "./sessions";

const A = "11111111-2222-4333-8444-555555555555";
const B = "22222222-2222-4333-8444-555555555555";
const C = "33333333-2222-4333-8444-555555555555";

const push = (full: boolean, upserts: { session: string; at?: number; state?: "working" | "idle" }[], removes: string[] = []) =>
  useSessions.getState().applyDelta(
    {
      type: "data_sessions",
      chan: 3,
      ...(full ? { full: true as const } : {}),
      upserts: upserts.map((u) => ({ session: u.session, folder: "~/x", title: "x", state: u.state ?? "idle", lastActivityAt: u.at ?? 2_000 })),
      removes,
    },
    "h1",
  );

/** How many times the store told its readers while `run` ran. */
function publishes(run: () => void): number {
  let n = 0;
  const stop = useSessions.subscribe(() => {
    n += 1;
  });
  run();
  stop();
  return n;
}

describe("a pushed list", () => {
  beforeEach(() => resetSessions());

  it("that says what is held tells nobody", () => {
    push(true, [{ session: A }, { session: B }]);
    expect(publishes(() => push(true, [{ session: A }, { session: B }]))).toBe(0);
    expect(publishes(() => push(false, [{ session: A }]))).toBe(0);
  });

  it("that changes one session and drops another is one publish, not two", () => {
    push(true, [{ session: A }, { session: B }]);
    expect(publishes(() => push(false, [{ session: A, at: 3_000 }], [B]))).toBe(1);
    expect(Object.keys(useSessions.getState().byKey)).toEqual([A]);
    expect(useSessions.getState().byKey[A]?.at).toBe(3_000);
  });

  it("that is whole and leaves a session out drops it in the same publish as its changes", () => {
    push(true, [{ session: A }, { session: B }]);
    expect(publishes(() => push(true, [{ session: A, state: "working" }, { session: C }]))).toBe(1);
    expect(useSessions.getState().order.slice().sort()).toEqual([A, C].sort());
  });

  it("leaves the sessions it did not change the ones held, so a selector of one draws for that one alone", () => {
    push(true, [{ session: A }, { session: B }]);
    const b = useSessions.getState().byKey[B];
    push(false, [{ session: A, at: 3_000 }]);
    expect(useSessions.getState().byKey[B]).toBe(b);
  });
});

describe("the list of a reader that is not on screen (the sidebar in a shut drawer)", () => {
  beforeEach(() => resetSessions());
  const list = (): readonly Session[] => sessionsOf(useSessions.getState());

  it("stays the one it drew while its sessions only move their time or how they stand", () => {
    push(true, [{ session: A }, { session: B }]);
    const drawn = list();
    push(false, [{ session: A, at: 3_000, state: "working" }]);
    expect(list()).not.toBe(drawn);
    expect(listWhileUnseen(drawn, list())).toBe(drawn);
  });

  it("is the new one when a session comes or goes, and when there was none yet", () => {
    expect(listWhileUnseen(undefined, list())).toBe(list());
    push(true, [{ session: A }, { session: B }]);
    const drawn = list();
    push(false, [{ session: C }]);
    expect(listWhileUnseen(drawn, list())).toBe(list());
    const three = list();
    push(false, [], [C]);
    expect(listWhileUnseen(three, list())).toBe(list());
    // the same count with another session in it is another list
    push(true, [{ session: A }, { session: C }]);
    expect(listWhileUnseen(drawn, list())).toBe(list());
  });
});
