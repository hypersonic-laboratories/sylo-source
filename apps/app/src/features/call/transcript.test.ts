import type { HeldCall } from "@sylo/protocol/client/call-held";
import { afterAll, describe, expect, test, vi } from "vitest";

// Toronto, the owner's zone. Each test file runs in a process of its own, so the zone is set before any date is made, and put back after.
const zone = process.env.TZ;
process.env.TZ = "America/Toronto";
afterAll(() => {
  process.env.TZ = zone;
});

// the file's saving reaches the platform; naming it doesn't
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("@/ui/shareFile", () => ({ shareFile: vi.fn(), utf8Bytes: vi.fn() }));

const { transcriptName, transcriptText } = await import("./transcript");

// Monday 19 October 2026, 9:30 PM in Toronto: already the 20th in UTC
const AT = Date.UTC(2026, 9, 20, 1, 30);
const held: HeldCall = {
  call: {
    type: "call",
    callId: "c1",
    state: "ended",
    opened: AT - 5000,
    name: "Bloor Dental",
    number: "+14165550134",
    topic: "Dentist",
    voice: "aster",
    recording: true,
    minutes: 10,
    placed: "approval",
    answered: AT,
    ended: AT + 60_000,
    seconds: 60,
    outcome: "booked",
    summary: "Moved to Thursday at 10 AM.",
    facts: ["Thursday, 10 AM"],
    asks: [{ id: 1, question: "Thursday or Friday?", status: "answered", answer: "Thursday" }],
  },
  lines: [
    { id: 1, speaker: "them", kind: "said", text: "Bloor Dental, this is Dana.", at: 1000, final: true },
    { id: 2, speaker: "you", kind: "note", text: "Mornings only", at: 4000, final: true },
    { id: 3, speaker: "sylo", kind: "press", text: "2", at: 6000, final: true },
    { id: 4, speaker: "sylo", kind: "gap", lengthMs: 5000, at: 7000, final: true },
  ],
};

describe("the transcript's file", () => {
  test("is named for the day the call was on where you are, as its first lines say, not the day in UTC", () => {
    expect(transcriptText(held, { sylo: "Sylo" })).toContain("Mon, Oct 19, 2026, 9:30 PM");
    expect(transcriptName(held)).toBe("Dentist call 2026-10-19.txt");
  });

  test("names every line, marks notes as heard by your Sylo alone, and ends with what came of it", () => {
    const text = transcriptText(held, { sylo: "Sylo" });
    expect(text).toContain("(416) 555-0134");
    expect(text).toContain("Called by Sylo, an AI, which said so at the start of the call, and that it was recorded.");
    expect(text).toContain("[0:01] Bloor Dental: Bloor Dental, this is Dana.");
    expect(text).toContain("[0:04] You, to Sylo only (not heard on the call): Mornings only");
    expect(text).toContain("[0:06] Sylo: Pressed 2");
    expect(text).toContain("[0:07] Sylo: Recording gap · 0:05");
    expect(text).toContain("Outcome: Booked with Bloor Dental. Moved to Thursday at 10 AM.");
    expect(text).toContain("- Asked you: Thursday or Friday? Thursday");
    expect(text).not.toContain("assistant");
    expect(transcriptText(held, { sylo: "Sylo", sample: true })).toContain("no one was called");
  });
});
