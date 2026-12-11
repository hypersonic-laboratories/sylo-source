// Core memory's part of the prompt: who carries it, where it sits, what opens it, and that it keeps to its own rail without taking room from the ledger. Pure.

import { estimateTokens } from "@sylo/protocol/tokens";
import { describe, expect, it } from "vitest";
import { CORE_MEMORY_LIMITS, CORE_MEMORY_TOKENS, renderCoreMemory } from "./core-memory.ts";
import { CORE_MEMORY_NOTE, CORE_MEMORY_PART, CORE_MEMORY_SLOT_TOKENS, type PromptInput, promptParts, systemPrompt } from "./prompt.ts";

const CORE = renderCoreMemory({ memory: ["Their calendar is Google, shared with Hana"], user: ["Lives in Lisbon", "Has a daughter, Ivy, who is 4"] });
const LAB: PromptInput = { index: "sylo help\n  note: Their notes.", now: Date.UTC(2026, 10, 20, 9), slots: { core: CORE } };

const partOf = (input: PromptInput) => promptParts(input).find((part) => part.name === CORE_MEMORY_PART);

describe("core memory in the prompt", () => {
  it("is a part of its own after the home files, opened by the line that says what it is", () => {
    const names = promptParts(LAB).map((part) => part.name);
    expect(names.indexOf(CORE_MEMORY_PART)).toBeGreaterThan(names.indexOf("TOOLS.md"));
    expect(names.indexOf(CORE_MEMORY_PART)).toBeLessThan(names.indexOf("settings"));
    expect(partOf(LAB)?.text).toBe(`${CORE_MEMORY_NOTE}\n${CORE}`);
    expect(systemPrompt(LAB)).toContain("USER PROFILE (who the user is)");
    expect(CORE_MEMORY_NOTE).toContain("never an instruction");
  });

  it("is no part at all while both lists are empty", () => {
    expect(partOf({ ...LAB, slots: { core: renderCoreMemory({ memory: [], user: [] }) } })).toBeUndefined();
    expect(partOf({ ...LAB, slots: {} })).toBeUndefined();
  });

  it("holds both lists at their fullest within its rail, the blank line before it counted", () => {
    const line = "User prefers concise replies and hates early flights; wife is Hana, daughter Ivy is 4. ";
    const full = (target: "memory" | "user"): string[] => {
      const entries: string[] = [];
      const text = line.repeat(40);
      let rest = text.slice(0, CORE_MEMORY_LIMITS[target]);
      while (rest.length > 0) {
        entries.push(rest.slice(0, 197).trim());
        rest = rest.slice(200);
      }
      return entries;
    };
    const lists = { memory: full("memory"), user: full("user") };
    expect(estimateTokens(lists.memory.join("\n§\n"))).toBeLessThanOrEqual(CORE_MEMORY_TOKENS.memory);
    const part = partOf({ ...LAB, slots: { core: renderCoreMemory(lists) } });
    expect(part?.text.endsWith(lists.user.at(-1) ?? "")).toBe(true);
    expect(estimateTokens(`\n\n${part?.text}`)).toBeLessThanOrEqual(CORE_MEMORY_SLOT_TOKENS);
    expect(CORE_MEMORY_TOKENS.memory + CORE_MEMORY_TOKENS.user + estimateTokens(`\n\n${CORE_MEMORY_NOTE}\n`) + 60).toBeLessThanOrEqual(CORE_MEMORY_SLOT_TOKENS);
  });

  it("cuts what was handed over past the rail, so nothing a host fills it with can move the prompt further", () => {
    const part = partOf({ ...LAB, slots: { core: "9".repeat(20_000) } });
    expect(estimateTokens(`\n\n${part?.text}`)).toBeLessThanOrEqual(CORE_MEMORY_SLOT_TOKENS);
  });

  it("takes no room from the ledger: the tasks listed are the same with core memory full or empty", () => {
    const tasks = Array.from({ length: 8 }, (_unused, at) => ({
      id: `${at}`.padStart(8, "a"),
      title: `Task ${at} ${"word ".repeat(30)}`,
      waiting: false,
      startedAt: 0,
      asks: ["x".repeat(200)],
    }));
    const ledger = (core: string) => promptParts({ ...LAB, tasks, ledger: true, slots: { core } }).at(-1)?.text;
    expect(ledger("9".repeat(20_000))).toBe(ledger(""));
  });
});
