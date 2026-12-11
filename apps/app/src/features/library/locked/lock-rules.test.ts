import { describe, expect, it } from "vitest";
import { emptyWords, lockWords, passwordProblem, passwordSetupLine, passwordWords, setupLine, signedWords, triedAs, waitWords, whyWords } from "./lock-rules";

describe("the password's rules (spec 2.3.6, step 7)", () => {
  it("wants 12 characters after NFC, at most 256, and counts a character once however it is typed", () => {
    expect(passwordProblem("short one")).toMatch(/at least 12/);
    expect(passwordProblem("x".repeat(257))).toMatch(/at most 256/);
    expect(passwordProblem("é".repeat(6))).toMatch(/at least 12/); // six letters once composed
    expect(passwordProblem("a thing only I would say")).toBeNull();
  });
  it("refuses any control character, NUL included", () => {
    expect(passwordProblem("a thing only I would say\u0000")).toMatch(/control/);
    expect(passwordProblem("a thing only\u0007 I would say")).toMatch(/control/);
    expect(passwordProblem("a thing only I would say\u007f")).toMatch(/control/);
  });
  it("refuses a very common password and one that is a character or two repeated, with no composition rules", () => {
    expect(passwordProblem("password1234")).toMatch(/common/);
    expect(passwordProblem("PASSWORD1234")).toMatch(/common/);
    expect(passwordProblem("abababababab")).toMatch(/common/);
    expect(passwordProblem("alllowercaseletterspass")).toBeNull();
  });
});

describe("what a try says", () => {
  it("reads the Worker's answers in plain words and never as an open Locked unless it is ok", () => {
    expect(triedAs({ outcome: "ok" })).toEqual({ kind: "ok" });
    expect(triedAs({ outcome: "wrong", left: 4 })).toEqual({ kind: "wrong", left: 4 });
    expect(triedAs({ outcome: "wait", seconds: 60 })).toEqual({ kind: "wait", seconds: 60 });
    expect(triedAs({ outcome: "stale" })).toEqual({ kind: "failed" });
    expect(triedAs({ outcome: "refused" })).toEqual({ kind: "failed" });
    expect(passwordWords({ kind: "wrong", left: 1 })).toBe("That’s not it. 1 try left before the password turns off.");
    expect(passwordWords({ kind: "wait", seconds: 60 })).toBe("Too many tries. Wait 1 minute and try again.");
    expect(passwordWords({ kind: "off" })).toMatch(/turned off/);
    expect(waitWords(3600)).toBe("1 hour");
    expect(waitWords(45)).toBe("45 seconds");
  });
  it("names the being as your Sylo, never an assistant, a bot or an agent", () => {
    const all = [...Object.values(lockWords), setupLine("a check"), passwordSetupLine("a check")].join(" ");
    expect(all).toMatch(/Your Sylo/);
    expect(all).not.toMatch(/assistant|\bbot\b|\bagent\b/i);
    expect(lockWords.moveOut).toBe("This takes it out of Locked.");
  });

  it("a view that cannot write never offers to upload or move things in, in words", () => {
    expect(emptyWords(true)).toMatch(/upload/);
    expect(emptyWords(false)).toBe("Nothing in Locked yet.");
    expect(`${lockWords.webWrite} ${emptyWords(false)}`).not.toMatch(/upload them here|Move things in/);
  });

  it("the offer and the password's line name the device's own check, never another platform's", () => {
    expect(setupLine("your fingerprint or screen lock")).toBe("Only you can open it, with your fingerprint or screen lock. Your Sylo can’t see inside.");
    expect(passwordSetupLine("your fingerprint or screen lock")).not.toContain("Face ID");
    expect(setupLine("Face ID or your passcode")).toContain("Face ID or your passcode");
  });
});

describe("the words for a phone with no check, and for a write that was not signed (spec 2.3.9)", () => {
  it("has one sentence per reason, and the path left: the password where one is set, else set-up elsewhere", () => {
    expect(whyWords("no_lock", false)).toBe("Locked needs a screen lock on this phone. Add one in Settings, then come back.");
    expect(whyWords("asks_nobody", true)).toBe(whyWords("invalidated", false));
    expect(whyWords("asks_nobody", false)).toContain("Sign this phone in again");
    expect(whyWords("no_hardware", true)).toBe("This phone can’t keep Locked’s keys in secure hardware. Open Locked here with its password.");
    expect(whyWords("no_hardware", false)).toBe("This phone can’t keep Locked’s keys in secure hardware. Set up Locked on your phone or computer.");
    expect(whyWords("keys_moving", true)).toBe("This phone’s keys are still being set up. Try again in a minute.");
  });

  it("says nothing for a cancel, its own words for each other reason, and never the closed words for one that is not an open that did not open", () => {
    const input = { check: "your fingerprint or screen lock", hasPassword: false };
    expect(signedWords("cancelled", input)).toBeUndefined();
    expect(signedWords("failed", input)).toBe("Your fingerprint or screen lock didn’t go through. Try again.");
    expect(signedWords("unavailable", input)).toBe("Couldn’t ask for your fingerprint or screen lock. Try again.");
    expect(signedWords("invalidated", input)).toBe(whyWords("invalidated", false));
    expect(signedWords("no_hardware", { ...input, hasPassword: true })).toBe(whyWords("no_hardware", true));
    expect(signedWords("lock_expired", input)).toBe("Couldn’t do that. Try again.");
    expect(signedWords("closed", input)).toBe("Locked stayed closed.");
    for (const reason of ["failed", "invalidated", "unavailable", "no_hardware", "no_lock", "asks_nobody", "keys_moving", "lock_expired"]) {
      expect(signedWords(reason, input)).not.toBe("Locked stayed closed.");
    }
  });
});
