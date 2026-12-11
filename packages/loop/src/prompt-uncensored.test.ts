import { describe, expect, test } from "vitest";
import { PREFIX_LIMIT, promptParts, systemPrompt, UNCENSORED_SWAPPED_LINE, uncensoredSwapTokens } from "./prompt.ts";
import { CORE_TEXT, UNCENSORED_TEXT } from "./prompt-text.ts";

const lab = { index: "", now: Date.UTC(2026, 11, 1) } as const;

describe("the Uncensored chat's prompt", () => {
  test("swaps the one line that would make a model refuse, and only for an Uncensored chat", () => {
    expect(CORE_TEXT).toContain(UNCENSORED_SWAPPED_LINE);
    const plain = systemPrompt(lab);
    const swapped = systemPrompt({ ...lab, uncensored: true });
    expect(plain).toContain(UNCENSORED_SWAPPED_LINE);
    expect(swapped).not.toContain(UNCENSORED_SWAPPED_LINE);
    expect(swapped).toContain(UNCENSORED_TEXT.trim());
    // The lines the main thread alone needs are the one other difference (prompt-main-thread.test.ts).
    const withoutMainThread = plain.replace(/- Your Heads-ups come too often[^\n]*\n/u, "");
    expect(withoutMainThread).not.toBe(plain);
    expect(swapped.replace(UNCENSORED_TEXT.trim(), UNCENSORED_SWAPPED_LINE)).toBe(withoutMainThread);
  });

  test("keeps what the research said must stay: the AI disclosure, a crisis line and a stop to role-play, and bans sexual content involving minors", () => {
    const line = UNCENSORED_TEXT;
    expect(line).toMatch(/say you're an AI/u);
    expect(line).toMatch(/crisis line/u);
    expect(line).toMatch(/role-play/u);
    expect(line).toMatch(/minor/u);
    expect(line).not.toMatch(/\b(agent|assistant|bot)\b/iu);
  });

  test("changes no other part of the prompt", () => {
    const names = (uncensored: boolean): string[] => promptParts({ ...lab, ...(uncensored ? { uncensored } : {}) }).map((part) => part.name);
    expect(names(true)).toEqual(names(false));
  });

  test("adds a few tokens, which the prefix measure holds to the lab limit", () => {
    expect(uncensoredSwapTokens()).toBeGreaterThan(0);
    expect(uncensoredSwapTokens()).toBeLessThan(250);
    expect(PREFIX_LIMIT).toBeGreaterThan(8000);
  });
});
