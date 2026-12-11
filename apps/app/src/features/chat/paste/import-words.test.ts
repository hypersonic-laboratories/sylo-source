// The words of a paste that goes in as a source: where it came from, how it is going, why one was turned away, and how its reading stands.
import { describe, expect, test } from "vitest";

import { FORGOTTEN, IN_FORGOTTEN, NOT_ABOUT_YOU, READING, REPEAT, STOPPED_CARRY, STOPPED_PERSON, X23, X25, Y8 } from "../../mepedia/imports/status.fixtures";
import type { WireStatus } from "../../mepedia/imports/status-view";
import {
  bubbleLabel,
  bubbleText,
  canTryAgain,
  fromOrigin,
  holdingOf,
  originOf,
  pastingWords,
  type Reading,
  readingLine,
  refusalWords,
  sourcePath,
  wayOf,
} from "./import-words";

const reading = (status: WireStatus | undefined, more: Partial<Reading> = {}): Reading => ({
  state: status?.phase === "reading" || status?.phase === "paused" ? "reading" : "done",
  chunks: 4,
  done: 4,
  ...(status === undefined ? {} : { status }),
  ...more,
});

describe("originOf", () => {
  test("the app the person pasted from, a file, and anything else as unknown", () => {
    expect(originOf("ChatGPT")).toBe("chatgpt");
    expect(originOf("Claude")).toBe("claude");
    expect(originOf("Gemini")).toBe("gemini");
    expect(originOf("Meta AI")).toBe("meta");
    expect(originOf("Muse")).toBe("muse");
    expect(originOf("file")).toBe("file");
    expect(originOf("Another app")).toBe("unknown");
  });
});

describe("fromOrigin", () => {
  test("the app for its logo, none for a file", () => {
    expect(fromOrigin("meta")).toBe("Meta AI");
    expect(fromOrigin("muse")).toBe("Muse");
    expect(fromOrigin("unknown")).toBe("Another app");
    expect(fromOrigin("file")).toBeUndefined();
  });
});

test("an import source opens under Mepedia's sources", () => {
  expect(sourcePath("abc")).toBe("/mepedia/importing?source=abc");
});

describe("pastingWords", () => {
  test("counts the parts held once there is more than one and one is", () => {
    expect(pastingWords(0, 8)).toBe("Pasting…");
    expect(pastingWords(3, 8)).toBe("Pasting 3 of 8 parts");
    expect(pastingWords(3, 8, true)).toBe("Sending 3 of 8 parts");
    expect(pastingWords(0, 8, true)).toBe("Sending…");
    expect(pastingWords(1, 1)).toBe("Pasting…");
    expect(pastingWords(9, 8)).toBe("Pasting 8 of 8 parts");
  });
});

describe("refusalWords", () => {
  test("each code the server names, plain", () => {
    expect(refusalWords("busy")).toBe("Your Sylo is busy reading another one. Try again in a moment.");
    expect(refusalWords("too_large")).toContain("more than 1 MB");
    expect(refusalWords("unavailable")).toBe("Your Sylo isn’t keeping new facts right now (Remember is off).");
    expect(refusalWords("full")).toContain("no room");
    for (const code of ["busy", "too_many", "too_large", "full", "unavailable", "offline", "unknown"]) expect(refusalWords(code)).not.toMatch(/paste/iu);
    expect(refusalWords("too_many")).toContain("another import");
  });
  test("while a history import is held, a new one is turned away with why: one at a time", () => {
    const paused = refusalWords("busy", "paused");
    expect(paused).toContain("one import at a time");
    expect(paused).toContain("paused");
    const stopped = refusalWords("too_many", "stopped");
    expect(stopped).toContain("one import at a time");
    expect(stopped).toContain("Carry it on");
    // only the codes that mean "another is being read" say so; the others keep their own words
    expect(refusalWords("offline", "paused")).toBe(refusalWords("offline"));
    for (const words of [paused, stopped]) expect(words).not.toMatch(/—|agent|assistant|\bbot\b|worker/iu);
  });
  test("a retry line for the codes that say nothing of the paste, and for one a device does not know", () => {
    for (const code of ["stale", "mismatch", "no_keys", "refused", "something_new"]) expect(refusalWords(code)).toBe("That didn’t go through. Try again.");
  });
  test("a try again is offered unless the person has to act first", () => {
    expect(["busy", "too_many", "stale", "mismatch", "no_keys", "refused", "offline", "unknown", "new"].every(canTryAgain)).toBe(true);
    expect(["too_large", "unavailable", "full"].some(canTryAgain)).toBe(false);
  });
  test("no word the copy lint turns away", () => {
    const codes = ["busy", "too_many", "too_large", "full", "unavailable", "offline", "unknown", "stale"];
    for (const code of codes) expect(refusalWords(code)).not.toMatch(/agent|assistant|bot\b/i);
  });
});

describe("readingLine", () => {
  test("nothing before the source says anything, and nothing from a server that does not say (C7)", () => {
    expect(readingLine(undefined)).toBeUndefined();
    expect(readingLine(reading(undefined))).toBeUndefined();
    expect(readingLine(reading(undefined, { state: "reading", done: 2 }))).toBeUndefined();
  });
  test("is the server's line, word for word, for every shape (C2)", () => {
    for (const status of [X25, X23, Y8, REPEAT, IN_FORGOTTEN, FORGOTTEN, READING, STOPPED_PERSON]) {
      expect(readingLine(reading(status))?.text).toBe(status.line);
    }
    expect(readingLine(reading(X25))).toEqual({ text: "25 new facts", tone: "plain" });
    expect(readingLine(reading(X23))?.text).toBe("23 new facts");
  });
  test("a stop that can be carried on warns, a stop by the person does not", () => {
    expect(readingLine(reading(STOPPED_CARRY))).toEqual({ text: STOPPED_CARRY.line, tone: "warn" });
    expect(readingLine(reading(STOPPED_PERSON, { state: "stopped", cut: "person" }))?.tone).toBe("plain");
  });
  test("a stop that was not the person's warns, whichever cut it was (keys, an error, the allowance)", () => {
    for (const cut of ["spend", "calls", "keys", "failed"] as const)
      expect(readingLine(reading(STOPPED_PERSON, { state: "stopped", cut }))?.tone, cut).toBe("warn");
    expect(readingLine(reading(STOPPED_PERSON, { state: "stopped", cut: "person" }))?.tone).toBe("plain");
    expect(readingLine(reading({ phase: "failed", title: "Import didn’t finish", line: "Couldn’t read it" }, { state: "stopped" }))?.tone).toBe("warn");
  });
  test("a forget on its way is its word and nothing else (C3)", () => {
    expect(readingLine(reading({ phase: "forgetting", title: "Forgetting…", line: "Forgetting…", quiet: true }))).toEqual({
      text: "Forgetting…",
      tone: "plain",
    });
  });
  test("nothing about the person offers to send it as a message, for a paste that is short enough", () => {
    expect(readingLine(reading(NOT_ABOUT_YOU))).toEqual({ text: "Nothing here was about you", tone: "plain", send: true });
    expect(readingLine(reading(NOT_ABOUT_YOU, { chunks: 20 }))?.send).toBe(true);
    expect(readingLine(reading(NOT_ABOUT_YOU, { chunks: 21 }))).toEqual({ text: "Nothing here was about you", tone: "plain" });
    expect(readingLine(reading(REPEAT))?.send).toBeUndefined();
  });
  test("a history is never offered back as a message", () => {
    const history = { phase: "done", from: "2024-07-01", to: "2024-07-02", messages: 12, read: 12 } as const;
    expect(readingLine(reading(NOT_ABOUT_YOU, { chunks: 3, history }))).not.toHaveProperty("send");
  });
});

describe("bubbleLabel", () => {
  test("the words, then the reading", () => {
    expect(bubbleLabel("Pasted 4 lines from Claude", undefined)).toBe("Pasted 4 lines from Claude");
    expect(bubbleLabel("Pasted 4 lines from Claude", { text: "Reading…", tone: "plain" })).toBe("Pasted 4 lines from Claude. Reading…");
  });
});

describe("holdingOf", () => {
  const history = { phase: "reading", from: "2023-01-02", to: "2025-12-30", messages: 10, read: 1 } as const;
  test("a paused history, and one the server says can carry on, are held; nothing else is (C6)", () => {
    expect(holdingOf(reading({ ...READING, phase: "paused" }, { history }))).toBe("paused");
    expect(holdingOf(reading(STOPPED_CARRY, { state: "stopped", history }))).toBe("stopped");
    expect(holdingOf(reading(READING, { history }))).toBeUndefined();
    expect(holdingOf(reading(STOPPED_PERSON, { state: "stopped", history }))).toBeUndefined();
    expect(holdingOf(reading(STOPPED_CARRY, { state: "stopped" }))).toBeUndefined();
    expect(holdingOf(reading(X25, { history: { ...history, phase: "done" } }))).toBeUndefined();
    // no status: nothing is held, and nothing is guessed from the extraction's cut (C7)
    expect(holdingOf(reading(undefined, { state: "stopped", history }))).toBeUndefined();
  });
});

describe("an import's bubble says how it came in", () => {
  test("a history is imported messages, a file imported lines, text pasted stays pasted", () => {
    expect(bubbleText("Pasted 218 lines from ChatGPT", "history")).toBe("Imported 218 messages from ChatGPT");
    expect(bubbleText("Pasted 1 line from Claude", "history")).toBe("Imported 1 message from Claude");
    expect(bubbleText("Pasted 12 lines from a file", "file")).toBe("Imported 12 lines from a file");
    expect(bubbleText("Pasted 12 lines from Claude", "paste")).toBe("Pasted 12 lines from Claude");
    expect(bubbleText("Something else", "history")).toBe("Something else");
    // the way is what the source says: a file by its origin, a history by its reading, text pasted otherwise
    const history = { phase: "done", from: "2024-07-01", to: "2024-07-02", messages: 12, read: 12 } as const;
    expect(wayOf({ from: "file" })).toBe("file");
    expect(wayOf({ from: "claude" })).toBe("paste");
    expect(wayOf({ from: "claude", history })).toBe("history");
    expect(wayOf({ from: "claude", extraction: { history } })).toBe("history");
  });

  test("a card whose source is not held never says Pasted, and counts nothing", () => {
    for (const text of ["Pasted 20 lines from ChatGPT", "Pasted 1 line from Claude", "Pasted 12 lines from a file", "Pasted 9 lines"]) {
      const first = bubbleText(text, undefined);
      expect(first).not.toMatch(/pasted/iu);
      expect(first).not.toMatch(/\d/u);
    }
    expect(bubbleText("Pasted 20 lines from ChatGPT", undefined)).toBe("Imported from ChatGPT");
    expect(bubbleText("Pasted 9 lines", undefined)).toBe("An import");
    expect(bubbleText("Something else", undefined)).toBe("Something else");
    expect(readingLine(undefined)).toBeUndefined();
  });
});
