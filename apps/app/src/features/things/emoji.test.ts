import { describe, expect, it } from "vitest";

import { emojiOf, KIND_EMOJI, kindEmoji, TODO_EMOJI } from "./emoji";

describe("the emoji at the head of a task's row", () => {
  it("is the run's kind's own mark until it has an emoji, and a task when it has no kind", () => {
    expect(kindEmoji(undefined)).toBe(KIND_EMOJI.task);
    expect(kindEmoji("browser")).toBe(KIND_EMOJI.browser);
    expect(kindEmoji("import")).toBe(KIND_EMOJI.import);
  });

  it("is a to-do's own, else the one for a to-do the person wrote, and a run's before its kind's", () => {
    const todo = { addedAt: 1, description: "", cta: null };
    expect(emojiOf({ todo: { ...todo, emoji: "📧" } })).toBe("📧");
    expect(emojiOf({ todo })).toBe(TODO_EMOJI);
    expect(emojiOf({ emoji: "🔎" })).toBe("🔎");
    expect(emojiOf({})).toBe(KIND_EMOJI.task);
  });
});
