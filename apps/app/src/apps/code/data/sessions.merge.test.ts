// The two lists that fill the sessions store (the connection's own, mirrored in, and the plane's push) never drop, re-key or strip what the other holds.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));
// the history entries (./historyEntry) read the platform: Node cannot parse react-native, and none is pushed off the web
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import type { Session } from "../model";
import { resetSessions, useSessions } from "./sessions";

const UUID = "11111111-2222-4333-8444-555555555555";
const RUN = "r4a37eb4c8b77f1f1";

const listed = (over: Partial<Session> = {}): Session => ({
  key: UUID,
  hostId: "h1",
  run: undefined,
  session: UUID,
  folder: "~/Developer/x",
  title: "x",
  state: "waiting",
  at: 1_000,
  harness: "claude",
  elsewhere: { program: undefined },
  ...over,
});

const push = (full: boolean, upserts: { session: string; run?: string; state?: "working" | "idle"; at?: number; title?: string }[], removes: string[] = []) =>
  useSessions.getState().applyDelta(
    {
      type: "data_sessions",
      chan: 3,
      ...(full ? { full: true as const } : {}),
      upserts: upserts.map((u) => ({
        session: u.session,
        ...(u.run === undefined ? {} : { run: u.run }),
        folder: "~/Developer/x",
        title: u.title ?? "x",
        state: u.state ?? "idle",
        lastActivityAt: u.at ?? 2_000,
      })),
      removes,
    },
    "h1",
  );

const held = () => useSessions.getState().byKey;

beforeEach(() => resetSessions());

describe("the sessions store under both lists", () => {
  it("keeps a session another program writes marked so through pushes and lists that alternate, never flapping", () => {
    const seen: boolean[] = [];
    for (let i = 0; i < 6; i++) {
      // the connection's list says it to the minute, so its time moves with every ask
      useSessions.getState().setAll([listed({ at: 1_000 + i * 7 })]);
      seen.push(held()[UUID]?.elsewhere !== undefined);
      push(i % 2 === 0, [{ session: UUID, state: i % 2 === 0 ? "working" : "idle", at: 2_000 + i }]);
      seen.push(held()[UUID]?.elsewhere !== undefined);
    }
    expect(seen.every(Boolean)).toBe(true);
    expect(Object.keys(held())).toEqual([UUID]);
  });

  it("takes the list's word when the other program stops", () => {
    useSessions.getState().setAll([listed()]);
    push(true, [{ session: UUID }]);
    useSessions.getState().setAll([listed({ elsewhere: undefined })]);
    expect(held()[UUID]?.elsewhere).toBeUndefined();
  });

  it("holds a run Remote started under the list's run key when the plane pushes it under its session id", () => {
    useSessions.getState().setAll([listed({ key: RUN, run: RUN, session: undefined, elsewhere: undefined })]);
    push(true, [{ session: UUID, run: RUN, state: "working" }]);
    expect(Object.keys(held())).toEqual([RUN]);
    expect(held()[RUN]?.state).toBe("working");
    expect(held()[RUN]?.session).toBe(UUID);
  });

  it("folds a row the plane pushed first into the list's run of it, one key", () => {
    push(true, [{ session: UUID, run: RUN, state: "working" }]);
    useSessions.getState().setAll([listed({ key: RUN, run: RUN, session: undefined, elsewhere: undefined })]);
    expect(Object.keys(held())).toEqual([RUN]);
    expect(held()[RUN]?.state).toBe("working");
  });

  it("keeps a listed session through a full push that leaves it out for a moment, and through a remove", () => {
    useSessions.getState().setAll([listed()]);
    push(true, []);
    expect(held()[UUID]).toBeDefined();
    push(false, [], [UUID]);
    expect(held()[UUID]).toBeDefined();
    // gone from the list too: gone
    useSessions.getState().setAll([]);
    expect(held()[UUID]).toBeUndefined();
  });

  it("keeps a session only the plane names when the list leaves it out, until the plane drops it", () => {
    push(true, [{ session: UUID }]);
    useSessions.getState().setAll([]);
    expect(held()[UUID]).toBeDefined();
    push(true, []);
    expect(held()[UUID]).toBeUndefined();
  });

  it("gives back the same object for a list that says the same", () => {
    useSessions.getState().setAll([listed()]);
    const first = held()[UUID];
    useSessions.getState().setAll([listed()]);
    expect(held()[UUID]).toBe(first);
  });
});
