// biome-ignore-all lint/security/noSecrets: Korean and Spanish words, not secrets.
import { describe, expect, test } from "vitest";
import { type BlockerClass, blockerOfCode, type CommandOutcome, commandsOf, failureMessage, failureOf, turnFailureMessage } from "./failure-outcome.ts";

const CLASSES: readonly BlockerClass[] = ["mac_in_use", "signed_out", "site_blocked", "declined", "unavailable", "other"];
const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+/u).filter((each) => each !== "");

describe("a failed task's message is written by code", () => {
  test("each blocker class gives the outcome and the fixed next step (two sentences, the site line's step being two of its own), and no source line", () => {
    const steps: Record<BlockerClass, string> = {
      mac_in_use: "I'll do it as soon as you step off your Mac.",
      signed_out: "It needs you signed in there first.",
      site_blocked: "The site wouldn't load, so it's worth another go later.",
      declined: "Say the word and I'll try again.",
      unavailable: "It couldn't get started just now. Say the word and I'll try again.",
      other: "Say the word and I'll try again.",
    };
    for (const blocker of CLASSES) {
      const text = failureMessage("Finding flights to Lisbon", blocker);
      expect(text.startsWith("I couldn't finish finding flights to Lisbon. "), blocker).toBe(true);
      expect(text.endsWith(steps[blocker]), blocker).toBe(true);
      expect(text).not.toContain("Sources:");
      expect(text, blocker).not.toMatch(/[?¿？]/u);
    }
    expect(sentences(failureMessage("Pay it", "other"))).toHaveLength(2);
    expect(sentences(failureMessage("Pay it", "signed_out"))).toHaveLength(2);
  });

  test("a title with stops of its own, proper nouns or a great length never adds a sentence or loses its name", () => {
    expect(failureMessage("Pay the bill. Then email me.", "other")).toBe("I couldn't finish pay the bill Then email me. Say the word and I'll try again.");
    expect(failureMessage("RoboForm login", "declined").startsWith("I couldn't finish RoboForm login. ")).toBe(true);
    expect(failureMessage("x".repeat(500), "other").length).toBeLessThan(160);
  });

  test("Spanish and Korean carry the same two parts", () => {
    expect(failureMessage("Buscar vuelos", "other", "es-MX")).toBe("No pude terminar Buscar vuelos. Dime y lo intento de nuevo.");
    expect(failureMessage("항공권 찾기", "other", "ko")).toBe('"항공권 찾기" 작업을 끝내지 못했어요. 말씀해 주시면 다시 해 볼게요.');
  });
});

describe("a conversation turn that ended on a failed browser or Mac command", () => {
  const failed = (blocker: BlockerClass | undefined, action = "browser open"): CommandOutcome => ({ action, error: true, blocker });
  const worked = (action = "browser read"): CommandOutcome => ({ action, error: false });

  test("is told by the class its last such command's error carries", () => {
    expect(failureOf([failed("site_blocked")])).toBe("site_blocked");
    expect(failureOf([worked(), failed("signed_out", "mac do")])).toBe("signed_out");
    expect(failureOf([failed("unavailable", "computer start")])).toBe("unavailable");
  });

  test("is not one when a command succeeded after it, when the error carries no class, or for a command of no tool", () => {
    expect(failureOf([failed("site_blocked"), worked("note add")])).toBeUndefined();
    expect(failureOf([failed(undefined)])).toBeUndefined();
    expect(failureOf([failed("declined", "todo add")])).toBeUndefined();
    expect(failureOf([])).toBeUndefined();
  });

  test("an error's code decides its class, never its text", () => {
    expect(blockerOfCode("box_unavailable")).toBe("unavailable");
    expect(blockerOfCode("browser_unreachable")).toBe("unavailable");
    expect(blockerOfCode("load_failed")).toBe("site_blocked");
    expect(blockerOfCode("unknown_flag")).toBeUndefined();
    expect(blockerOfCode(undefined)).toBeUndefined();
  });

  test("a task started with a tool fails when none of that tool's commands worked, whatever other commands did after", () => {
    const run = [failed("unavailable"), worked("web read"), worked("note add")];
    expect(failureOf(run)).toBeUndefined();
    expect(failureOf(run, "browser")).toBe("unavailable");
    expect(failureOf([failed("unavailable"), worked("browser read")], "browser")).toBeUndefined();
    expect(failureOf([worked("web read")], "browser")).toBeUndefined();
  });

  test("is two sentences of code's, in each language, never a title or a question", () => {
    expect(turnFailureMessage("signed_out")).toBe("I couldn't finish that. It needs you signed in there first.");
    expect(turnFailureMessage("other", "es")).toBe("No pude terminar eso. Dime y lo intento de nuevo.");
    expect(turnFailureMessage("other", "ko")).toBe("그 일을 끝내지 못했어요. 말씀해 주시면 다시 해 볼게요.");
    expect(sentences(turnFailureMessage("declined"))).toHaveLength(2);
  });
});

describe("the one function that decides, for a task that ended done over failed commands", () => {
  const toolResult = (action: string, isError: boolean, text: string, blocker?: string) => ({
    role: "toolResult",
    isError,
    details: { action, ...(blocker === undefined ? {} : { blocker }) },
    content: [{ type: "text", text }],
  });

  test("reads a task's messages as commands, and a done run whose last browser command was an error with a class is a failure", () => {
    const messages = [
      { role: "user", content: "Your task: sign in" },
      toolResult("browser open", true, "browser_unreachable: the box could not be reached", "site_blocked"),
      { role: "assistant", content: [{ type: "text", text: "I tried and the page did not load." }] },
    ];
    expect(commandsOf(messages)).toEqual([{ action: "browser open", error: true, blocker: "site_blocked" }]);
    expect(failureOf(commandsOf(messages))).toBe("site_blocked");
  });

  test("is no failure when a command worked after it, or when the last one names no class, or when only a note command failed", () => {
    expect(
      failureOf(commandsOf([toolResult("browser open", true, "timed out", "site_blocked"), toolResult("browser read", false, "the page text")])),
    ).toBeUndefined();
    expect(failureOf(commandsOf([toolResult("browser click", true, "something odd")]))).toBeUndefined();
    expect(failureOf(commandsOf([toolResult("note add", true, "timed out")]))).toBeUndefined();
  });
});
