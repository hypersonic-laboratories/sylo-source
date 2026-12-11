// A guest's page lists only the sessions its own page started (ids that carry the guest mark): the owner's are held by the store and never listed, before or after the edge says it is a guest.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { setGuest } from "@/core/guest";
import { resetSessions, sessionsOf, useSessions } from "./sessions";

const OWNER = "11111111-2222-4333-8444-555555555555";
const GUEST = "22222222-2222-4333-8444-677565737400";

const push = () =>
  useSessions.getState().applyDelta(
    {
      type: "data_sessions",
      chan: 3,
      full: true,
      upserts: [OWNER, GUEST].map((session) => ({ session, folder: "~/x", title: "x", state: "idle" as const, lastActivityAt: 2_000 })),
      removes: [],
    },
    "h1",
  );

describe("a guest's list", () => {
  beforeEach(() => resetSessions());
  afterEach(() => setGuest(false));

  it("holds the owner's sessions out of the list and keeps its own", () => {
    setGuest(true);
    push();
    expect(sessionsOf(useSessions.getState()).map((s) => s.session)).toEqual([GUEST]);
  });

  it("cuts a list read before the edge's word came, when the word comes", () => {
    push();
    expect(sessionsOf(useSessions.getState())).toHaveLength(2);
    setGuest(true);
    expect(sessionsOf(useSessions.getState()).map((s) => s.session)).toEqual([GUEST]);
  });

  it("lists every session for a login that is not a guest's", () => {
    push();
    expect(sessionsOf(useSessions.getState())).toHaveLength(2);
  });
});
