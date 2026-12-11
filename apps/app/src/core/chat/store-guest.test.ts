// The guest view follows the edge's word on each welcome and nothing else: the app's own connection (a full device's welcome never names `guest_view`) is never a guest's.
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isGuest, setGuest } from "../guest.ts";
import { AT, opened } from "./fake-edge.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
  setGuest(false);
});

describe("the guest flag", () => {
  it("is off after a welcome without guest_view, and the fake edge never says it", async () => {
    setGuest(true);
    await opened();
    expect(isGuest()).toBe(false);
  });

  it("is on after a welcome that names guest_view, and off again after one that does not", async () => {
    const { socket } = await opened();
    socket.receive({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps: ["guest_view"] } as never);
    expect(isGuest()).toBe(true);
    socket.receive({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps: [] } as never);
    expect(isGuest()).toBe(false);
  });
});
