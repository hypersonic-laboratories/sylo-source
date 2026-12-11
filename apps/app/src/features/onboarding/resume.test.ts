// A sign-in code step reopens on relaunch while its code lives, and only then; a launch past the start (the intro, after a kill there) opens
// where the walk is, never back on signing in.
import { describe, expect, it } from "vitest";

import { PENDING_MS } from "../../core/auth/pending-sign-in.ts";
import { launchRoute, mockResume, resendLeft } from "./resume-rules.ts";

const OPENED = 5_000_000;

describe("mockResume", () => {
  it("reopens the code step while the code lives", () => {
    expect(mockResume(OPENED, OPENED + 1_000)).toBe("/phone-code");
    expect(mockResume(OPENED, OPENED + PENDING_MS - 1)).toBe("/phone-code");
  });

  it("is the start again once the code's life is over", () => {
    expect(mockResume(OPENED, OPENED + PENDING_MS)).toBeNull();
  });

  it("is the start with no code opened, or a clock that ran backwards", () => {
    expect(mockResume(null, OPENED)).toBeNull();
    expect(mockResume(OPENED, OPENED - 1)).toBeNull();
  });
});

describe("resendLeft", () => {
  it("counts on from when the code went out", () => {
    expect(resendLeft(1_000, 1_000, 30)).toBe(30);
    expect(resendLeft(1_000, 6_000, 30)).toBe(25);
    expect(resendLeft(1_000, 5_500, 30)).toBe(26);
  });
  it("is none once the time is up", () => {
    expect(resendLeft(1_000, 31_000, 30)).toBe(0);
    expect(resendLeft(1_000, 900_000, 30)).toBe(0);
  });
  it("starts over with nothing sent, or a clock gone backwards", () => {
    expect(resendLeft(null, 5_000, 30)).toBe(30);
    expect(resendLeft(9_000, 5_000, 30)).toBe(30);
  });
});

describe("launchRoute", () => {
  it("opens on the code step when the walk is at its start and a code is on its way (killed on the code step)", () => {
    expect(launchRoute("/sign-in", "/sign-in", "/sign-in")).toBe("/sign-in");
    expect(launchRoute("/phone", "/phone", "/phone-code")).toBe("/phone-code");
  });

  it("opens on the start with no code on its way", () => {
    expect(launchRoute("/sign-in", "/sign-in", null)).toBe("/sign-in");
    expect(launchRoute("/web-login", "/sign-in", null)).toBe("/web-login");
  });

  it("opens where the walk is once past the start: the intro after a kill on it, the egg, Chat, never back to a kept code", () => {
    for (const entry of ["/arrival", "/where", "/egg", "/name", "/chat", "/join"]) {
      expect(launchRoute(entry, "/sign-in", null)).toBe(entry);
      expect(launchRoute(entry, "/sign-in", "/sign-in")).toBe(entry);
      expect(launchRoute(entry, "/phone", "/phone-code")).toBe(entry);
    }
  });
});
