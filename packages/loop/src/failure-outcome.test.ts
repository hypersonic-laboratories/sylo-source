// biome-ignore-all lint/security/noSecrets: Korean and Spanish words, not secrets.
import { describe, expect, test } from "vitest";
import { type BlockerClass, blockerOfCode, failureMessage } from "./failure-outcome.ts";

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

test("an error's code decides its class, never its text", () => {
  expect(blockerOfCode("box_unavailable")).toBe("unavailable");
  expect(blockerOfCode("browser_unreachable")).toBe("unavailable");
  expect(blockerOfCode("load_failed")).toBe("site_blocked");
  expect(blockerOfCode("unknown_flag")).toBeUndefined();
  expect(blockerOfCode(undefined)).toBeUndefined();
});
