// The words that stop or interrupt a coding session without the model (the commands spec, rule 176): the whole message is the command, one step or two, and a bare verb or a
// command that is only part of a message is not one. Each row fails when the parser takes more or less than it should.
import { describe, expect, it } from "vitest";
import { sessionControl } from "./session-control.ts";

describe("sessionControl", () => {
  it.each([
    ["Interrupt it, then stop it", ["interrupt", "stop"], "it"],
    ["stop the session", ["stop"], "session"],
    ["Pause Claude Code.", ["interrupt"], "session"],
    ["please stop it now", ["stop"], "it"],
    ["Interrupt the session, then stop it", ["interrupt", "stop"], "session"],
    ["interrupt it and stop it", ["interrupt", "stop"], "it"],
    ["interrupt it and then stop it", ["interrupt", "stop"], "it"],
    ["interrupt it then stop it", ["interrupt", "stop"], "it"],
    ["interrupt it, stop it", ["interrupt", "stop"], "it"],
    ["interrupt it, then stop the session", ["interrupt", "stop"], "it"],
    ["okay cancel that!", ["stop"], "it"],
    ["  Kill   the   coding session  ", ["stop"], "session"],
    ["end the claude code session please", ["stop"], "session"],
    ["stop the run", ["stop"], "session"],
    ["stop claude", ["stop"], "session"],
    ["ｓｔｏｐ ｉｔ", ["stop"], "it"],
  ] as const)("takes %j", (text, steps, target) => {
    expect(sessionControl(text)).toEqual({ steps, target });
  });

  it.each([
    "stop",
    "interrupt",
    "pause.",
    "stop it and start one in x",
    "tell it to stop",
    "don't stop it",
    "stop reading that page",
    "stop the music",
    "interrupt it, stop it, then start it",
    "interrupt it, then stop it, then stop it",
    "stop it, then start it",
    "stop it because it is slow",
    "stop it. then start one in x",
    "stop the session in x",
    "please",
    "",
    "detén la sesión",
  ])("leaves %j to the model", (text) => {
    expect(sessionControl(text)).toBeUndefined();
  });
});
