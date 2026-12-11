import { describe, expect, it } from "vitest";
import { type CompositionPlan, checkPlan, lyricsPlan, PLAN_LIMITS, STYLE_FILL } from "./music-plan.ts";

const lines = (count: number, prefix = "line"): string[] => Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`);
const stanza = (count: number, tag?: string): string => [...(tag === undefined ? [] : [`[${tag}]`]), ...lines(count)].join("\n");

function planOf(lyrics: string, seconds: number, style?: string) {
  const result = lyricsPlan(lyrics, seconds * 1000, style);
  if (!result.ok) {
    throw new Error(result.message);
  }
  return result.plan;
}

const shape = (plan: CompositionPlan) => plan.chunks.map((chunk) => [chunk.text.split("\n").length, chunk.duration_ms]);

describe("lyricsPlan, the worked cases", () => {
  it("splits a 10-line stanza at 150 s into 5 + 5 lines over 75,000 + 75,000", () => {
    expect(shape(planOf(stanza(10), 150))).toEqual([
      [5, 75_000],
      [5, 75_000],
    ]);
  });

  it("shares a 3-line stanza at 240 s evenly, 2 + 1 lines over 120,000 + 120,000, not 160,000 + 80,000", () => {
    expect(shape(planOf(stanza(3), 240))).toEqual([
      [2, 120_000],
      [1, 120_000],
    ]);
  });

  it("splits a 5-line stanza at 240 s into 3 + 2 lines over 120,000 each", () => {
    expect(shape(planOf(stanza(5), 240))).toEqual([
      [3, 120_000],
      [2, 120_000],
    ]);
  });

  it("refuses a one-line stanza at 150 s and sings it for 90,000 at 90 s", () => {
    const refused = lyricsPlan("only line", 150_000);
    expect(refused).toMatchObject({ ok: false, code: "invalid_flag_value" });
    expect(shape(planOf("only line", 90))).toEqual([[1, 90_000]]);
  });

  it("pads a short part to 3,000 from the longest: 20 lines and 1 line at 30 s give 27,000 + 3,000", () => {
    expect(shape(planOf(`${stanza(20)}\n\nsolo`, 30))).toEqual([
      [20, 27_000],
      [1, 3_000],
    ]);
  });

  it("refuses eleven one-line stanzas at 30 s", () => {
    const lyrics = lines(11).join("\n\n");
    expect(lyricsPlan(lyrics, 30_000)).toMatchObject({ ok: false, message: expect.stringContaining("at least 3 seconds") });
  });

  it("splits a 31-line stanza at 240 s: 16 + 15, then the first evenly into 8 + 8, 61,936 + 61,935 + 116,129", () => {
    expect(shape(planOf(stanza(31), 240))).toEqual([
      [8, 61_936],
      [8, 61_935],
      [15, 116_129],
    ]);
  });

  it("holds a [Chorus] stanza of 30 lyric lines to 29 lines with the tag (30 serialized) and 1 line without", () => {
    const plan = planOf(stanza(30, "Chorus"), 60);
    expect(plan.chunks.map((chunk) => chunk.text.split("\n").length)).toEqual([30, 1]);
    expect(plan.chunks[0]?.text.startsWith("[Chorus]\n")).toBe(true);
    expect(plan.chunks[1]?.text.startsWith("[")).toBe(false);
  });
});

describe("lyricsPlan, refusals and styles", () => {
  it("refuses a line of 201 characters and accepts one of 200", () => {
    expect(lyricsPlan("x".repeat(201), 60_000)).toMatchObject({ ok: false, code: "invalid_flag_value" });
    expect(lyricsPlan("x".repeat(200), 60_000).ok).toBe(true);
  });

  it("refuses empty lyrics, lyrics over 3000 characters and a section name of 101 characters", () => {
    expect(lyricsPlan("  \n\n ", 60_000).ok).toBe(false);
    expect(lyricsPlan(`${"abcdefghij ".repeat(300)}`, 60_000).ok).toBe(false);
    expect(lyricsPlan(`[${"n".repeat(101)}]\nla`, 60_000).ok).toBe(false);
    expect(lyricsPlan(`[${"n".repeat(100)}]\nla`, 60_000).ok).toBe(true);
  });

  it("gives the first chunk at least six styles, filled by genre, and every chunk the same list", () => {
    const plan = planOf(stanza(10), 150, "heavy rock, moody");
    const first = plan.chunks[0]?.positive_styles ?? [];
    expect(first.length).toBeGreaterThanOrEqual(PLAN_LIMITS.minFirstStyles);
    expect(first.slice(0, 2)).toEqual(["heavy rock", "moody"]);
    expect(STYLE_FILL[0]?.styles).toContain(first[2]);
    expect(plan.chunks.every((chunk) => chunk.positive_styles === first && chunk.negative_styles.length === 0)).toBe(true);
  });

  it("keeps at most ten styles of fifty characters", () => {
    const many = Array.from({ length: 14 }, (_, i) => `${"s".repeat(60)}${i}`).join(",");
    const styles = planOf("hello", 60, many).chunks[0]?.positive_styles ?? [];
    expect(styles).toHaveLength(10);
    expect(styles.every((each) => Array.from(each).length <= 50)).toBe(true);
  });
});

describe("checkPlan", () => {
  const chunk = { text: "la", positive_styles: ["a"], negative_styles: [] as string[] };

  it("passes a plan inside the limits and rejects a 2,999 ms and a 120,001 ms chunk", () => {
    expect(checkPlan({ chunks: [{ ...chunk, duration_ms: 60_000 }] }, 60_000)).toBeUndefined();
    expect(checkPlan({ chunks: [{ ...chunk, duration_ms: 2_999 }] }, 2_999)).toBeDefined();
    expect(checkPlan({ chunks: [{ ...chunk, duration_ms: 120_001 }] }, 120_001)).toBeDefined();
  });

  it("counts the tag line among the 30 and its characters among the 200, and wants the sum to equal the length", () => {
    const text = ["[Verse]", ...lines(30)].join("\n");
    expect(checkPlan({ chunks: [{ ...chunk, text, duration_ms: 60_000 }] }, 60_000)).toBeDefined();
    expect(checkPlan({ chunks: [{ ...chunk, text: "y".repeat(201), duration_ms: 60_000 }] }, 60_000)).toBeDefined();
    expect(checkPlan({ chunks: [{ ...chunk, duration_ms: 60_000 }] }, 61_000)).toBeDefined();
    expect(checkPlan({ chunks: [{ ...chunk, positive_styles: [], duration_ms: 60_000 }] }, 60_000)).toBeDefined();
  });
});

describe("lyricsPlan, the property", () => {
  it("answers 2,000 random lyrics with a named refusal or a plan that passes checkPlan, keeps every line in order and sums to the length", () => {
    let seed = 12_345;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return seed % n;
    };
    let planned = 0;
    for (let round = 0; round < 2_000; round += 1) {
      const stanzas = Array.from({ length: 1 + random(40) }, (_, s) => {
        const named = random(3) === 0 ? [`[Part ${s}]`] : [];
        return [...named, ...Array.from({ length: 1 + random(70) }, () => `w${random(9)}`.repeat(1 + random(40)).slice(0, 1 + random(200)))].join("\n");
      });
      const text = stanzas.join("\n\n");
      const length = (30 + random(211)) * 1000;
      const result = lyricsPlan(text, length);
      if (!result.ok) {
        expect(result.code).toBe("invalid_flag_value");
        expect(result.message).toMatch(/at most 200|at most 2 minutes|at least 3 seconds|1 to 3000/u);
        continue;
      }
      planned += 1;
      expect(checkPlan(result.plan, length)).toBeUndefined();
      const sent = result.plan.chunks.flatMap((chunk) => chunk.text.split("\n").filter((line) => !/^\[Part \d+\]$/u.test(line)));
      const expected = stanzas.flatMap((each) => each.split("\n").filter((line) => !/^\[Part \d+\]$/u.test(line)));
      expect(sent).toEqual(expected);
      expect(result.plan.chunks.every((chunk) => chunk.duration_ms >= 3_000 && chunk.duration_ms <= 120_000)).toBe(true);
    }
    expect(planned).toBeGreaterThan(50);
  });
});
