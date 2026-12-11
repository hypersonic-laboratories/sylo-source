import { describe, expect, it } from "vitest";
import { LEGACY_SPLIT_UNTIL } from "../legacy-split";
import { STRESS_SIZE, stressLines, stressReply, tokens } from "./stress-data";

describe("the stress chat", () => {
  const lines = stressLines(STRESS_SIZE, Date.UTC(2026, 9, 22));

  it("holds 2,000 messages in the shapes that cost the most to draw", () => {
    expect(lines).toHaveLength(2000);
    expect(new Set(lines.map((line) => line.id)).size).toBe(2000);
    const sylo = lines.filter((line) => line.from === "sylo").map((line) => line.text);
    expect(sylo.some((text) => text.includes("| --- |") || text.includes("|---|") || /\n\|/.test(text))).toBe(true);
    expect(sylo.some((text) => text.includes("```"))).toBe(true);
    expect(lines.some((line) => line.image !== undefined)).toBe(true);
    expect(lines.some((line) => line.replyTo !== undefined)).toBe(true);
    expect(Math.max(...lines.map((line) => line.text.length))).toBeGreaterThan(1000);
  });

  it("holds replies from before and after one reply became one message, each with its turn, and replies quoting what no message says", () => {
    const sylo = lines.filter((line) => line.from === "sylo");
    expect(sylo.every((line) => line.turn !== undefined)).toBe(true);
    expect(lines.every((line) => Number.isInteger(line.at))).toBe(true);
    const old = sylo.filter((line) => line.at < LEGACY_SPLIT_UNTIL).length;
    expect(old).toBeGreaterThan(400);
    expect(sylo.length - old).toBeGreaterThan(400);
    const quoted = sylo.filter((line) => line.text.startsWith("> ")).map((line) => line.text.split("\n\n")[0]);
    expect(quoted.length).toBeGreaterThan(20);
    expect(lines.some((line) => quoted.some((quote) => line.text.startsWith(quote.replace(/^> /gm, ""))))).toBe(false);
  });

  it("is the same chat every run", () => {
    expect(stressLines(50, 0)).toEqual(stressLines(50, 0));
  });

  it("streams a long reply with a table and code as word pieces that add up to it", () => {
    const reply = stressReply(1);
    expect(reply).toContain("```");
    expect(reply).toMatch(/\n\|/);
    const pieces = tokens(reply);
    expect(pieces.join("")).toBe(reply);
    expect(pieces.length).toBeGreaterThan(800);
  });
});
