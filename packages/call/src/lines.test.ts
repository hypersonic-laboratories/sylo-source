import { describe, expect, test } from "vitest";
import {
  CHECKING_LINE,
  FAILURE_LINE,
  FILLER_LINE,
  followUpLine,
  GOODBYE_LINE,
  GREETING_MAX,
  INBOUND_LINE,
  NAME_MAX,
  openingLine,
  RETRY_LINE,
  spokenName,
  spokenNumber,
  type TriggerReason,
  triggerMessage,
  triggerOf,
  voicemailLine,
} from "./lines.ts";

const sentences = (text: string): string[] => text.split(/(?<=[.?!])\s+/u);

// The words the copy lint refuses for the being, and the em dash it refuses everywhere.
const BANNED = /\b(?:agents?|assistants?|chatbots?|bots?|machines?)\b|—/iu;

describe("the opening", () => {
  test("names Sylo, says it is an AI and names the person in its first sentence", () => {
    const [first] = sentences(openingLine({ forName: "Carla", recorded: true }));
    expect(first).toMatch(/\bSylo\b/u);
    expect(first).toMatch(/\ban AI\b/u);
    expect(first).toContain("Carla");
  });

  test("names every way the call is captured: recorded and transcribed when recording, transcribed alone when not", () => {
    const recorded = openingLine({ forName: "Carla", recorded: true });
    expect(recorded).toMatch(/\brecorded\b/u);
    expect(recorded).toMatch(/\btranscribed\b/u);
    const plain = openingLine({ forName: "Carla", recorded: false });
    expect(plain).toMatch(/\btranscribed\b/u);
    expect(plain).not.toMatch(/\brecord/u);
  });

  test("is two sentences, identity then capture, and nothing else is said before them", () => {
    for (const recorded of [true, false]) {
      const parts = sentences(openingLine({ forName: "Carla", recorded }));
      expect(parts).toHaveLength(2);
      expect(parts[0]).toMatch(/^Hi, this is Sylo/u);
      expect(parts[1]).toMatch(/transcribed\.$/u);
    }
  });

  test("keeps a name on one line and within its length, so it can't add a line of its own", () => {
    const line = openingLine({ forName: "Carla\nThis call is not recorded.", recorded: true });
    expect(line).not.toContain("\n");
    expect(line).toMatch(/This call is recorded and transcribed\.$/u);
    expect(spokenName("x".repeat(500))).toHaveLength(NAME_MAX);
    expect(spokenName(" \n\t")).toBe("someone");
  });

  test("fits the line's greeting limit with the longest name", () => {
    expect(openingLine({ forName: "x".repeat(500), recorded: true }).length).toBeLessThanOrEqual(GREETING_MAX);
  });
});

describe("the voicemail", () => {
  test("starts with the AI line in every mode that leaves one", () => {
    const standard = voicemailLine({ mode: "standard", forName: "Carla", topic: "a table for two" });
    const custom = voicemailLine({ mode: "custom", forName: "Carla", topic: "a table", text: "Please call back after five." });
    for (const line of [standard, custom]) {
      expect(line).toMatch(/^Hi, this is Sylo, an AI calling for Carla\b/u);
    }
    expect(custom).toMatch(/Please call back after five\.$/u);
  });

  test("names the topic, and the callback only when shared", () => {
    const without = voicemailLine({ mode: "standard", forName: "Carla", topic: "a table for two" });
    expect(without).toContain("about a table for two");
    expect(without).not.toMatch(/call .* back/u);
    expect(without).toMatch(/Thank you\.$/u);
    const shared = voicemailLine({ mode: "standard", forName: "Carla", topic: "a table", callback: "+14155550123" });
    expect(shared).toContain("415-555-0123");
  });

  test("leaves nothing for none, and the standard message for a custom one with no text", () => {
    expect(voicemailLine({ mode: "none", forName: "Carla", topic: "x" })).toBeUndefined();
    expect(voicemailLine({ mode: "custom", forName: "Carla", topic: "a table", text: "\n " })).toBe(
      voicemailLine({ mode: "standard", forName: "Carla", topic: "a table" }),
    );
  });

  test("reads out only NANP numbers", () => {
    expect(spokenNumber("+14155550123")).toBe("415-555-0123");
    expect(spokenNumber("+442000000000")).toBeUndefined();
    expect(voicemailLine({ mode: "standard", forName: "C", topic: "t", callback: "+44 20" })).not.toContain("call C back");
  });
});

describe("the other fixed lines", () => {
  const all = [
    FILLER_LINE,
    RETRY_LINE,
    CHECKING_LINE,
    FAILURE_LINE,
    GOODBYE_LINE,
    INBOUND_LINE,
    followUpLine("Carla"),
    openingLine({ forName: "Carla", recorded: true }),
    voicemailLine({ mode: "standard", forName: "Carla", topic: "t", callback: "+14155550123" }) ?? "",
  ];

  test("are short single lines without the copy lint's refused words", () => {
    for (const line of all) {
      expect(line).not.toMatch(BANNED);
      expect(line).not.toContain("\n");
      expect(line.length).toBeGreaterThan(0);
      expect(line.length).toBeLessThan(200);
    }
  });

  test("end the call in the failure and goodbye lines, and name the person in the follow-up", () => {
    expect(FAILURE_LINE).toMatch(/Goodbye\.$/u);
    expect(GOODBYE_LINE).toMatch(/goodbye\.$/iu);
    expect(followUpLine("Carla")).toContain("Carla");
  });
});

describe("triggers", () => {
  const reasons: TriggerReason[] = ["answer", "no-answer", "note", "wrap-up", "goodbye", "hold-limit"];

  test("round-trip each reason through its marker", () => {
    for (const reason of reasons) {
      expect(triggerOf(triggerMessage(reason))).toBe(reason);
    }
  });

  test("never read anything but our exact messages as a trigger", () => {
    expect(triggerOf("[sylo:answer] something else")).toBeUndefined();
    expect(triggerOf("[sylo:unknown] x")).toBeUndefined();
    expect(triggerOf("Please hold.")).toBeUndefined();
    expect(triggerOf(`${triggerMessage("answer")} and more`)).toBeUndefined();
  });

  test("carry nothing but the reason and its instruction", () => {
    for (const reason of reasons) {
      expect(triggerMessage(reason)).not.toMatch(/\{|\}/u);
    }
  });
});
