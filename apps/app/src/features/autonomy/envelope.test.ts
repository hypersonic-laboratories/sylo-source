import type { EnvelopeFrame } from "@sylo/protocol/client/call";
import { describe, expect, test } from "vitest";

import { capsChanged, capsOf, envelopeLine, envelopeRefusedWords, isCallsNote, levelMove, signWords, stepCap } from "./envelope";

const NOW = new Date(2026, 9, 22, 12, 0, 0).getTime();
const DAY = 86_400_000;
const caps = { perDay: 3, minutes: 10, own: false, share: false };
const active: EnvelopeFrame = { type: "envelope", state: "active", version: 2, at: NOW - DAY, expires: new Date(2027, 0, 20).getTime(), call: caps, used: 1 };
const none: EnvelopeFrame = { type: "envelope", state: "none", version: 0 };
const expired: EnvelopeFrame = { type: "envelope", state: "expired", version: 2, at: NOW - 91 * DAY, expires: NOW - DAY, call: caps };

describe("the Transcendence envelope", () => {
  test("is signed when Transcendence is chosen, and withdrawn when another level is", () => {
    expect(levelMove("transcendence", none)).toBe("sign");
    expect(levelMove("transcendence", undefined)).toBe("sign");
    expect(levelMove("transcendence", expired)).toBe("sign");
    expect(levelMove("transcendence", active)).toBe("keep");
    expect(levelMove("proactive", active)).toBe("withdraw");
    expect(levelMove("conservative", expired)).toBe("withdraw");
    expect(levelMove("proactive", none)).toBe("keep");
  });

  test("defaults to 3 calls a day of 10 minutes, neither your voice nor sharing", () => {
    expect(capsOf(undefined)).toEqual({ perDay: 3, minutes: 10, own: false, share: false });
    expect(capsOf({ ...active, call: { perDay: 7, minutes: 15, own: true, share: false } }).perDay).toBe(7);
  });

  test("keeps each cap in its bounds, and says when the limits differ from what was signed", () => {
    expect(stepCap({ ...caps, perDay: 10 }, "perDay", 1).perDay).toBe(10);
    expect(stepCap({ ...caps, minutes: 1 }, "minutes", -1).minutes).toBe(1);
    expect(stepCap(caps, "minutes", 1).minutes).toBe(11);
    expect(capsChanged(active, caps)).toBe(false);
    expect(capsChanged(active, { ...caps, share: true })).toBe(true);
    expect(capsChanged(expired, caps)).toBe(true);
  });

  test("says until when it holds and today's use, or that calls ask first", () => {
    expect(envelopeLine(active, NOW)).toBe("Until Jan 20 · 1 of 3 used today");
    expect(envelopeLine(none, NOW)).toBe("Not set. Calls ask first.");
    expect(envelopeLine(expired, NOW)).toBe("Ended. Calls ask first until you sign again.");
  });

  test("says why it wasn't set, and nothing when the person cancelled the check", () => {
    expect(envelopeRefusedWords("refused", "invalid")).toBe("That signature didn’t check out. Sign again.");
    expect(envelopeRefusedWords("offline")).toBe("Not connected, so nothing changed.");
    expect(signWords("cancelled")).toBeUndefined();
    expect(signWords("keys_moving")).toBe("This device is still setting up its keys. Try again in a moment.");
  });
});

describe("the words that are a state, not a failure", () => {
  test("where calls or signing aren't possible reads as a note; a failure stays an error", () => {
    expect(isCallsNote(envelopeRefusedWords("refused", "unavailable"))).toBe(true);
    expect(isCallsNote(envelopeRefusedWords("device_required"))).toBe(true);
    expect(isCallsNote(signWords("no_device") ?? "")).toBe(true);
    expect(isCallsNote(envelopeRefusedWords("offline"))).toBe(false);
    expect(isCallsNote(envelopeRefusedWords("refused", "invalid"))).toBe(false);
  });
});
