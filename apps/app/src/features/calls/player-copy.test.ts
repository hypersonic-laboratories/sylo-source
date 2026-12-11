import { describe, expect, test } from "vitest";

import { type PlayerNoteInput, playerNote } from "./player-copy";

describe("what the player says when it has no recording", () => {
  test("a call with a transcript points at it", () => {
    expect(playerNote({ status: "none", hasWords: true })).toBe("Not recorded. The transcript is below.");
  });

  test("a call with no recording and no transcript says nothing was recorded, and never points at words that aren't there", () => {
    expect(playerNote({ status: "none", hasWords: false })).toBe("Nothing was recorded.");
  });

  test("no state mentions a transcript unless the call has one", () => {
    const states: PlayerNoteInput[] = [
      { status: undefined },
      { status: "opening" },
      { status: "none", hasWords: false },
      { status: "failed" },
      { status: "failed", why: "no_device" },
      { status: "ready", playing: "error" },
      { status: "ready" },
    ];
    for (const state of states) expect(playerNote(state) ?? "").not.toMatch(/transcript/i);
  });

  test("the recording's own problems are worded, and a recording that plays says nothing", () => {
    expect(playerNote({ status: "failed", why: "no_device" })).toBe("This device can’t open the recording. Use your phone.");
    expect(playerNote({ status: "failed" })).toBe("The recording couldn’t be opened.");
    expect(playerNote({ status: "ready", playing: "error" })).toBe("It couldn’t be played. Try again.");
    expect(playerNote({ status: "ready" })).toBeUndefined();
    expect(playerNote({ status: "opening" })).toBe("Opening the recording…");
  });
});
