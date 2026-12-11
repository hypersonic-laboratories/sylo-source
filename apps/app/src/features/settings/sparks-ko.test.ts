import { afterEach, describe, expect, it, vi } from "vitest";

// The clock words are the real ones (the alias the bundler knows and the runner does not); a signed-in build reads its plan from your Sylo.
vi.mock("@/features/things/time", async () => await import("../things/time"));
vi.mock("@/api", () => ({ MOCK: false }));

import { setLocale } from "@/i18n";
import { dayAt } from "../things/time";
import { type Plan, refillLine, refillWhen } from "./sparks";

const NOW = new Date(2026, 9, 7, 10).getTime();
const plan = (refillsAt: number, exact = false, used = 100e6): Plan => ({
  tier: "free",
  name: "Free",
  sparks: { used, limit: 250e6, refillsAt, exact },
  storage: { used: 0, limit: 5e9 },
});

afterEach(() => setLocale("en"));

describe("the refill line", () => {
  it("keeps English as it was", () => {
    expect(refillWhen(plan(dayAt(NOW, 1, 0)), NOW)).toBe("tomorrow");
    expect(refillLine(plan(dayAt(NOW, 4, 0)), NOW)).toMatch(/^Your weekly Sparks refill on \w+,\sOct\s11\.$/);
  });

  it("reads in Korean, with the date written the Korean way", () => {
    setLocale("ko");
    expect(refillLine(plan(dayAt(NOW, 1, 0)), NOW)).toBe("매주 받는 스파크는 내일 다시 채워져요.");
    expect(refillLine(plan(dayAt(NOW, 4, 0)), NOW).replace(/\u00A0/g, " ")).toBe("매주 받는 스파크는 10월 11일 (일)에 다시 채워져요.");
    expect(refillWhen(plan(dayAt(NOW, 1, 15), true), NOW)).toMatch(/^내일 오후 3:00에$/);
  });

  it("says what is left in Korean near the end", () => {
    setLocale("ko");
    expect(refillLine(plan(dayAt(NOW, 1, 0), false, 240e6), NOW)).toBe("이번 주 스파크가 약 4% 남았어요. 내일 다시 채워져요.");
  });
});
