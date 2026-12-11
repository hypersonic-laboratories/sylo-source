import { describe, expect, it } from "vitest";
import { weekLowLine } from "./sparks-words.ts";

const NOW = Date.UTC(2026, 11, 5, 12);
const DAY = 24 * 60 * 60_000;

describe("the line as the week nears its end", () => {
  it("says what is left as a whole percent and when the Sparks refill, counted from now", () => {
    expect(weekLowLine({ used: 82, limit: 100, renews: NOW + 3 * DAY }, NOW, undefined)).toBe(
      "About 18% of this week's Sparks left. They refill in about 3 days.",
    );
    expect(weekLowLine({ used: 80, limit: 100, renews: NOW + DAY + 60_000 }, NOW, "en-US")).toBe(
      "About 20% of this week's Sparks left. They refill in about a day.",
    );
    expect(weekLowLine({ used: 99.9, limit: 100, renews: NOW + 3_600_000 }, NOW, undefined)).toBe(
      "About 1% of this week's Sparks left. They refill within a day.",
    );
  });

  it("is in the person's language where one is held, with the plan card's words", () => {
    expect(weekLowLine({ used: 80, limit: 100, renews: NOW + 2 * DAY }, NOW, "ko-KR")).toBe("이번 주 스파크가 약 20% 남았어요. 약 2일 뒤에 다시 채워져요.");
    expect(weekLowLine({ used: 80, limit: 100, renews: NOW + 2 * DAY }, NOW, "es")).toBe(
      "Te queda cerca del 20% de los Sparks de esta semana. Se renuevan en más o menos 2 días.",
    );
  });
});
