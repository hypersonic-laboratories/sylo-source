import { describe, expect, it } from "vitest";

import { isAway, type LinkFacts, linkStateOf } from "./link-state.ts";

const retrying = (attempt: number): LinkFacts["status"] => ({ kind: "retrying", attempt, delayMs: 500, wasOpened: true });
const connecting = (attempt: number): LinkFacts["status"] => ({ kind: "connecting", attempt });

describe("whether the phone reaches its Sylo, in one word", () => {
  it("is online with the socket open and the link up", () => {
    expect(linkStateOf({ isOpen: true, status: connecting(1) })).toBe("online");
  });

  it("is offline the moment the connection says the link is down, open socket or not", () => {
    expect(linkStateOf({ isOpen: false, status: retrying(1), isLinkDown: true })).toBe("offline");
    expect(linkStateOf({ isOpen: true, status: connecting(1), isLinkDown: true })).toBe("offline");
  });

  it("is not offline for an app in the background: it is stopped, and connects when it returns", () => {
    expect(linkStateOf({ isOpen: false, status: { kind: "stopped" }, isLinkDown: true })).toBe("connecting");
    expect(linkStateOf({ isOpen: false, status: { kind: "stopped" } })).toBe("connecting");
  });

  it("keeps a restart's quick reconnect out of an outage, and calls a Sylo that stays away unreachable", () => {
    expect(linkStateOf({ isOpen: false, status: retrying(1) })).toBe("connecting");
    expect(linkStateOf({ isOpen: false, status: connecting(2) })).toBe("connecting");
    expect(linkStateOf({ isOpen: false, status: retrying(2) })).toBe("unreachable");
    expect(linkStateOf({ isOpen: false, status: connecting(3) })).toBe("unreachable");
  });

  it("is blocked, not away, when the person must act: signed out, or an app too old", () => {
    expect(linkStateOf({ isOpen: false, status: { kind: "no_credentials", reason: "signed_out" } })).toBe("blocked");
    expect(linkStateOf({ isOpen: false, status: { kind: "wrong_protocol" }, isLinkDown: true })).toBe("blocked");
  });

  it("calls only offline and unreachable away", () => {
    expect(isAway("offline")).toBe(true);
    expect(isAway("unreachable")).toBe(true);
    expect(["online", "connecting", "blocked"].some((state) => isAway(state as never))).toBe(false);
  });
});
