import { describe, expect, it } from "vitest";
import { isSendKey, primaryAction } from "./composer-logic.ts";
import { noticeLine, presenceLine, statusLine } from "./copy.ts";

const AT = 1_700_000_000_000;

describe("presenceLine", () => {
  it("says what your Sylo is doing, preferring its own label", () => {
    expect(presenceLine({ type: "presence", state: "idle", since: AT }, true)).toBeUndefined();
    expect(presenceLine({ type: "presence", state: "thinking", since: AT }, true)).toBe("Thinking");
    expect(presenceLine({ type: "presence", state: "working", since: AT, label: "Checking flights" }, true)).toBe("Checking flights");
    expect(presenceLine({ type: "presence", state: "needs-you", since: AT }, true)).toBe("Needs you");
    expect(presenceLine({ type: "presence", state: "sleeping", since: AT }, true)).toBe("Asleep");
    expect(presenceLine(undefined, false)).toBe("Away");
  });
});

describe("statusLine", () => {
  it("stays quiet while connected and through a first quick retry", () => {
    expect(statusLine({ kind: "connecting", attempt: 1 }, true, false)).toBeUndefined();
    expect(statusLine({ kind: "retrying", attempt: 1, delayMs: 500, wasOpened: true }, false, false)).toBeUndefined();
    expect(statusLine({ kind: "connecting", attempt: 1 }, false, false)).toBeUndefined();
  });

  it("speaks up when the connection keeps failing, can't start, or the app is too old", () => {
    expect(statusLine({ kind: "retrying", attempt: 3, delayMs: 2000, wasOpened: false }, false, false)).toMatch(/Can't reach your Sylo/);
    expect(statusLine({ kind: "no_credentials", reason: "no_account" }, false, false)).toMatch(/isn't set up/);
    expect(statusLine({ kind: "no_credentials", reason: "signed_out" }, false, false)).toMatch(/signed out/);
    expect(statusLine({ kind: "stopped" }, true, true)).toMatch(/Update the app/);
  });
});

describe("noticeLine", () => {
  it("explains input that didn't go out", () => {
    expect(noticeLine({ kind: "not_sent", problem: "too_long" })).toMatch(/too long/);
    expect(noticeLine({ kind: "stop_not_sent" })).toMatch(/nothing was stopped/);
    expect(noticeLine({ kind: "host_not_sent", action: "pause" })).toBe("Not connected, so your Mac wasn't paused.");
    expect(noticeLine({ kind: "host_not_sent", action: "forget" })).toBe("Not connected, so your Mac wasn't removed.");
  });
});

describe("the composer", () => {
  it("sends what's written, even mid-reply, and offers stop only with nothing written", () => {
    expect(primaryAction("hi", false)).toBe("send");
    expect(primaryAction("hi", true)).toBe("send");
    expect(primaryAction("  ", true)).toBe("stop");
    expect(primaryAction("", false)).toBe("none");
  });

  it("sends on Enter on the web only, and never with Shift", () => {
    expect(isSendKey("Enter", false, true)).toBe(true);
    expect(isSendKey("Enter", true, true)).toBe(false);
    expect(isSendKey("Enter", false, false)).toBe(false);
    expect(isSendKey("a", false, true)).toBe(false);
  });
});
