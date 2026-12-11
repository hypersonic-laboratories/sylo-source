import { describe, expect, test } from "vitest";

import { consentWords, takeMs, takeProblem, undoLeft, voiceLine, voicePhase, voiceRefusedWords } from "./voice-clone";

const take = (ms: number, more: { peak?: number; metered?: boolean; bytes?: number } = {}) => ({
  bytes: new Uint8Array(more.bytes ?? 1000),
  ms,
  peak: more.peak ?? 0.5,
  metered: more.metered ?? true,
});

describe("your voice", () => {
  test("takes a take of 10 to 60 seconds that heard someone", () => {
    expect(takeProblem(take(31_000))).toBeUndefined();
    expect(takeProblem(take(9_000))).toBe("A bit longer: at least 10 seconds.");
    expect(takeProblem(take(61_000))).toBe("Keep it under 60 seconds.");
    expect(takeProblem(take(20_000, { peak: 0.01 }))).toBe("We couldn’t hear you. Check your microphone and try again.");
    // an unmetered take isn't judged on silence
    expect(takeProblem(take(20_000, { peak: 0, metered: false }))).toBeUndefined();
    expect(takeProblem(take(20_000, { bytes: 0 }))).toBe("Nothing was recorded. Try again.");
    expect(takeMs(30_000.6)).toBe(30_001);
    expect(takeMs(60_400)).toBe(60_000);
  });

  test("shows a take on its way from here before your Sylo's word, then its word", () => {
    expect(voicePhase(undefined, false)).toBe("unknown");
    expect(voicePhase({ type: "voice_clone", state: "none" }, true)).toBe("sending");
    expect(voicePhase({ type: "voice_clone", state: "making" }, false)).toBe("making");
    expect(voiceLine("ready", "Made today")).toBe("Made today");
    expect(voiceLine("failed", undefined)).toBe("Couldn’t be made. Record again.");
  });

  test("says why a take didn't go, by the server's code or what kept it here", () => {
    expect(voiceRefusedWords("refused", "passage")).toBe("That didn’t match the passage. Read it as written and try again.");
    expect(voiceRefusedWords("refused", "busy")).toBe("That’s enough tries for today. Try again tomorrow.");
    expect(voiceRefusedWords("refused", "exists")).toBe("You already have a voice. Delete it first.");
    expect(voiceRefusedWords("offline")).toBe("Not connected. Try again once you are.");
    expect(voiceRefusedWords("device_required")).toBe("Make your voice on your phone.");
    expect(voiceRefusedWords("refused", "something_new")).toBe("That didn’t work. Try again.");
  });

  test("says nothing when the person cancelled the check, and why otherwise", () => {
    expect(consentWords("cancelled")).toBeUndefined();
    expect(consentWords("unavailable")).toBe("Set up Face ID, a fingerprint or a passcode to agree.");
    expect(undoLeft(10_000, 2_500)).toBe(8);
    expect(undoLeft(10_000, 12_000)).toBe(0);
  });
});
