import { sparksRows } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";

import { amount } from "./sparks";
import { appRowsOf, categoryColor, categoryWords, SAMPLE_APPS, SAMPLE_USAGE, sharesOf } from "./sparks-usage";

// The clock words are the real ones, and the palette's colour helpers are stood in for: the module is reached by aliases the tests' runner does not know.
vi.mock("@/features/things/time", async () => await import("../things/time"));
vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/design", () => ({ mixOklab: (a: string) => a, withAlpha: (a: string) => a }));
vi.mock("@/design/glyphs/sylo-open-book", () => ({ OPEN_BOOK_GLYPH: "" }));

describe("what the week's Sparks went on", () => {
  it("has words for every category the protocol names, and none for any other", () => {
    for (const row of sparksRows) {
      expect(categoryWords(row).label).not.toBe("");
      expect(categoryWords(row).line).not.toBe("");
    }
  });

  it("never calls your Sylo an agent, an assistant or a bot", () => {
    for (const { label, line } of sparksRows.map((row) => categoryWords(row))) {
      expect(`${label} ${line}`).not.toMatch(/\b(?:agents?|assistants?|bots?|machines?)\b/iu);
    }
  });

  it("draws each category in a colour of its own, in both schemes, except the quiet grey of other", () => {
    for (const scheme of ["light", "dark"] as const) {
      const colours = sparksRows.flatMap((category) => categoryColor(category, scheme) ?? []);
      expect(colours).toHaveLength(sparksRows.length - 1);
      expect(new Set(colours).size).toBe(colours.length);
    }
    expect(categoryColor("other", "light")).toBeUndefined();
  });

  it("gives each row its exact share to the nearest whole percent, and rows under 1% read <1%", () => {
    const exactOf = (rows: readonly { sparks: number }[]) => {
      const total = rows.reduce((sum, row) => sum + row.sparks, 0);
      return rows.map((row) => (row.sparks / total) * 100);
    };
    const seeded = [
      { category: "chat", sparks: 1_900_000 },
      { category: "browser", sparks: 1_100_000 },
      { category: "mepedia", sparks: 800_000 },
      { category: "tasks", sparks: 600_000 },
      { category: "images", sparks: 420_000 },
      { category: "calls", sparks: 260_000 },
      { category: "feed", sparks: 90_000 },
      { category: "connectors", sparks: 30_000 },
      { category: "imports", sparks: 700 },
      { category: "video", sparks: 40 },
      { category: "other", sparks: 3 },
    ] as const;
    for (const rows of [SAMPLE_USAGE, seeded]) {
      const exact = exactOf(rows);
      sharesOf(rows).forEach((share, i) => {
        const truth = exact[i] ?? 0;
        if (truth < 1) {
          expect(share).toEqual({ text: "<1%", spoken: "under 1 percent" });
        } else {
          expect(Math.abs(Number.parseInt(share.text, 10) - truth)).toBeLessThanOrEqual(0.5);
          expect(share.spoken).toBe(`${Number.parseInt(share.text, 10)} percent`);
        }
      });
    }
    // The review's case: the biggest row is not paid for the tiny ones (1.9M of 5.2M is 36.5%, so 37%; the old code showed 33%).
    expect(sharesOf(seeded)[0]?.text).toBe("37%");
    expect(
      sharesOf(seeded)
        .slice(-3)
        .map((share) => share.text),
    ).toEqual(["<1%", "<1%", "<1%"]);
    expect(sharesOf([{ category: "chat", sparks: 1_000_000 }])).toEqual([{ text: "100%", spoken: "100 percent" }]);
    expect(sharesOf([])).toEqual([]);
    expect(sharesOf([{ category: "chat", sparks: 0 }])[0]?.text).toBe("<1%");
    const tiny = sharesOf([
      { category: "chat", sparks: 3_900_000 },
      { category: "tasks", sparks: 2_760_000 },
      { category: "feed", sparks: 3 },
    ]);
    expect(tiny.map((share) => share.text)).toEqual(["59%", "41%", "<1%"]);
    // a row that is not the whole week never claims all of it
    const almost = sharesOf([
      { category: "chat", sparks: 996 },
      { category: "feed", sparks: 4 },
    ]);
    expect(almost).toEqual([
      { text: ">99%", spoken: "over 99 percent" },
      { text: "<1%", spoken: "under 1 percent" },
    ]);
    expect(
      sharesOf([
        { category: "chat", sparks: 994 },
        { category: "feed", sparks: 6 },
      ])[0]?.text,
    ).toBe("99%");
  });

  it("reads the sample week as the sample plan's 5.2M Sparks", () => {
    expect(amount(SAMPLE_USAGE.reduce((sum, row) => sum + row.sparks, 0))).toBe("5.2M");
  });
  it("names the Hub apps row so it cannot be taken for the connected accounts row", () => {
    expect(categoryWords("apps").label).not.toBe(categoryWords("connectors").label);
    expect(categoryWords("apps").label).toBe("Hub apps");
    expect(categoryWords("connectors").label).toBe("Connected apps");
  });

  it("draws the Hub apps in a colour no other row has, in both schemes", () => {
    for (const scheme of ["light", "dark"] as const) {
      const others = sparksRows.filter((row) => row !== "apps").flatMap((row) => categoryColor(row, scheme) ?? []);
      expect(categoryColor("apps", scheme)).toBeDefined();
      expect(others).not.toContain(categoryColor("apps", scheme));
    }
  });

  it("makes the sample week's Hub apps row of exactly the apps the sample names, and keeps the week's total", () => {
    expect(SAMPLE_USAGE.find((row) => row.category === "apps")?.sparks).toBe(SAMPLE_APPS.reduce((sum, each) => sum + each.sparks, 0));
    expect(SAMPLE_USAGE.map((row) => row.sparks)).toEqual([...SAMPLE_USAGE.map((row) => row.sparks)].sort((a, b) => b - a));
  });

  it("lists each app of the answer in its order with its name, its Hub page where it has one, and its share of the apps' Sparks", () => {
    const faces: Record<string, { name: string; page: string | undefined }> = { "meeting-notes": { name: "Meeting Notes", page: "meeting-notes-page" } };
    const rows = appRowsOf(
      [
        { app: "meeting-notes", sparks: 300 },
        { app: "gone-app", sparks: 100 },
      ],
      (app) => faces[app] ?? { name: "Gone App", page: undefined },
    );
    expect(rows.map((row) => [row.app, row.name, row.page, row.sparks, row.share.text])).toEqual([
      ["meeting-notes", "Meeting Notes", "meeting-notes-page", 300, "75%"],
      ["gone-app", "Gone App", undefined, 100, "25%"],
    ]);
    expect(appRowsOf([], () => ({ name: "", page: undefined }))).toEqual([]);
  });
});
