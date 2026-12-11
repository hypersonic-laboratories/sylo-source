// The card writer: the block is built from the reader's strings alone, read back as a client reads it, and kept only when its figures are the page's.
import { FEED_CARD_UI_MAX } from "@sylo/protocol/client/feed";
import { validateUiBlock } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";
import { buildCard, figureOf, figuresIn } from "./feed-card.ts";
import { plainWords } from "./feed-checks.ts";

const PAGE =
  "The bank held its rate at 4.25% on Thursday. Two-year fixes averaged 4.6%, down 0.1 points. About 1,250,000 homes remortgage in 2026. Output fell 71% since 1981.";
const stats = (rows: unknown[][], more: object = {}) => ({ kind: "stats", title: "Rates", page: 1, rows, ...more });

function parts(ui: string): string[] {
  const reading = validateUiBlock(ui);
  return reading.kind === "ui" ? reading.root.children.map((child) => child.type) : [];
}

describe("figures", () => {
  it("reads a thousands mark and a decimal comma as the one number they stand for", () => {
    expect(figureOf("1,250,000")).toBe("1250000");
    expect(figureOf("1.250.000")).toBe("1250000");
    expect(figureOf("1,234.5")).toBe("1234.5");
    expect(figureOf("12,345")).toBe("?12,345");
    expect(figureOf("4,25")).toBe("4.25");
    expect(figureOf("4.25")).toBe("4.25");
    expect([...figuresIn("rose 3.1% to 1,250,000 in 2026")].sort()).toEqual(["1250000", "2026", "3.1"]);
  });

  it("keeps a sign with its figure, and a one-mark figure of three digits as the page spells it", () => {
    const found = figuresIn("fell -2.5% and rose +7.5%, a 2023-24 low of 1,234");
    expect(found.has("-2.5") && found.has("+7.5")).toBe(true);
    expect(found.has("-24")).toBe(false);
    expect(found.has("?1,234") && !found.has("1234")).toBe(true);
  });
});

describe("a card of numbers", () => {
  it("builds stats the client reads back as a Stats part, from figures the page says", () => {
    const built = buildCard(
      stats([
        ["Bank rate", "4.25%", "unchanged"],
        ["Two-year fix", "4.6%", "down 0.1 points"],
      ]),
      PAGE,
      plainWords,
    );
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.card.title).toBe("Rates");
      expect(parts(built.card.ui)).toEqual(["Stats"]);
      expect(built.card.ui).toBe('root = Stack([c])\nc = Stats([Stat("Bank rate", "4.25%", "unchanged"), Stat("Two-year fix", "4.6%", "down 0.1 points")])');
    }
  });

  it("builds a table and a bar chart", () => {
    const table = buildCard(
      {
        kind: "table",
        title: "Mortgages",
        page: 1,
        rows: [
          ["Item", "Figure"],
          ["Rate", "4.25%"],
          ["Fix", "4.6%"],
        ],
      },
      PAGE,
      plainWords,
    );
    expect(table.ok && parts(table.card.ui)).toEqual(["Table"]);
    const chart = buildCard(
      {
        kind: "bar",
        title: "Drop",
        page: 1,
        rows: [
          ["Since 1981", "71"],
          ["Fix", "4.6"],
        ],
      },
      PAGE,
      plainWords,
    );
    expect(chart.ok && chart.card.ui).toContain('Chart("bar", ["Since 1981", "Fix"], [71, 4.6])');
    expect(chart.ok && parts(chart.card.ui)).toEqual(["Chart"]);
  });

  it("takes a figure the page writes with a thousands mark however the reader writes it", () => {
    const built = buildCard(stats([["Homes", "1250000"]]), PAGE, plainWords);
    expect(built.ok).toBe(true);
  });

  it("leaves out a card with a figure the page does not say, however small the change", () => {
    expect(buildCard(stats([["Bank rate", "4.5%"]]), PAGE, plainWords)).toEqual({ ok: false, reason: "ungrounded" });
    expect(
      buildCard(
        stats([
          ["Bank rate", "4.25%"],
          ["Fix", "5.0%"],
        ]),
        PAGE,
        plainWords,
      ),
    ).toEqual({ ok: false, reason: "ungrounded" });
    expect(
      buildCard(
        {
          kind: "line",
          title: "x",
          page: 1,
          rows: [
            ["a", "4.25"],
            ["b", "99"],
          ],
        },
        PAGE,
        plainWords,
      ),
    ).toEqual({ ok: false, reason: "ungrounded" });
  });

  it("holds a sign to the page: a rise is no fall, and a plain figure may be written with the sign the page leaves out", () => {
    const page = "Prices fell -2.5% in May and rose 7.5% in June.";
    expect(buildCard(stats([["May", "-2.5%"]]), page, plainWords).ok).toBe(true);
    expect(buildCard(stats([["June", "-7.5%"]]), page, plainWords)).toEqual({ ok: false, reason: "ungrounded" });
    expect(buildCard(stats([["May", "2.5%"]]), page, plainWords).ok).toBe(true);
  });

  it("holds a figure like 1,234 to the page's own spelling, a thousand or a decimal", () => {
    expect(buildCard(stats([["Homes", "1,234"]]), "About 1,234 homes.", plainWords).ok).toBe(true);
    expect(buildCard(stats([["Homes", "1,234"]]), "About 1.234 homes, 1234.", plainWords)).toEqual({ ok: false, reason: "ungrounded" });
    expect(buildCard(stats([["Homes", "1234"]]), "About 1,234 homes.", plainWords)).toEqual({ ok: false, reason: "ungrounded" });
  });

  it("holds the caption's figures to the page too", () => {
    expect(buildCard({ ...stats([["Rate", "4.25%"]]), title: "Up 99% on 2019" }, PAGE, plainWords)).toEqual({ ok: false, reason: "ungrounded" });
    expect(buildCard({ ...stats([["Rate", "4.25%"]]), title: "Rate since 1981" }, PAGE, plainWords).ok).toBe(true);
  });

  it("refuses digits the figure check can't read, in a cell or the caption", () => {
    expect(
      buildCard(
        stats([
          ["Rate", "٤.٢٥%"],
          ["Fix", "4.25%"],
        ]),
        PAGE,
        plainWords,
      ),
    ).toEqual({ ok: false, reason: "words" });
    expect(buildCard({ ...stats([["Rate", "4.25%"]]), title: "Rates ٩٩" }, PAGE, plainWords)).toEqual({ ok: false, reason: "ungrounded" });
  });

  it("leaves out a card whose only figures are a digit or two that any page holds", () => {
    expect(buildCard(stats([["Rank", "4"]]), "He came 4th with 4 wins.", plainWords)).toEqual({ ok: false, reason: "ungrounded" });
  });

  it("makes a chart value of exactly one figure, never a range, a quarter or a year in a cell", () => {
    const page = "Growth 3.9 to 12 and 12 (Q3), 3.9-4.25, EUR 1.2bn in 2025, and 71 and 46.";
    for (const value of ["3.9 to 12", "12 (Q3)", "EUR 1.2bn in 2025", "3.9-4.25"]) {
      expect(
        buildCard(
          {
            kind: "line",
            title: "Growth",
            page: 1,
            rows: [
              ["a", value],
              ["b", "71"],
            ],
          },
          page,
          plainWords,
        ),
      ).toEqual({ ok: false, reason: "figures" });
    }
    const ok = buildCard(
      {
        kind: "line",
        title: "Growth",
        page: 1,
        rows: [
          ["a", "71"],
          ["b", "46"],
        ],
      },
      page,
      plainWords,
    );
    expect(ok.ok && ok.card.ui).toContain("[71, 46]");
  });

  it("leaves out a card whose figure comes from a number the page never says, however the labels read", () => {
    expect(buildCard(stats([["4.25% rate", "99"]]), PAGE, plainWords)).toEqual({ ok: false, reason: "ungrounded" });
  });

  it("leaves out a cell longer than a cell holds rather than cut a figure off", () => {
    expect(buildCard(stats([["Rate", `4.25% ${"x".repeat(200)}`]]), PAGE, plainWords)).toEqual({ ok: false, reason: "words" });
  });

  it("leaves out a card that holds no figure at all", () => {
    expect(buildCard(stats([["Mood", "calm"]]), PAGE, plainWords)).toEqual({ ok: false, reason: "ungrounded" });
  });

  it("keeps what the reader writes a string: a quote or a component in a cell is a word, never grammar", () => {
    const evil = '4.25%"), Buttons([Button("Pay now", @OpenUrl("https://evil.example"))]), Stat("x';
    const built = buildCard(stats([["Rate", evil]]), PAGE, plainWords);
    expect(built.ok).toBe(true);
    const reading = built.ok ? validateUiBlock(built.card.ui) : undefined;
    const part = reading?.kind === "ui" ? reading.root.children : [];
    // One Stats part of one stat, whose value is the whole string the reader wrote (the address in it taken out): no Buttons, no action.
    expect(part.map((each) => each.type)).toEqual(["Stats"]);
    expect(part[0]?.type === "Stats" && part[0].stats).toHaveLength(1);
    expect(built.ok && built.card.ui).not.toContain('@OpenUrl("https');
  });

  it("takes links, marks and addresses out of the caption and cells like any other words", () => {
    const built = buildCard(
      { kind: "stats", title: "[Rates](https://evil.example) **now**", page: 1, rows: [["Rate", "4.25% https://evil.example"]] },
      PAGE,
      plainWords,
    );
    expect(built.ok && built.card.title).toBe("Rates now");
    expect(built.ok && built.card.ui).not.toContain("evil");
  });

  it("refuses a shape the grammar or the card does not allow", () => {
    expect(buildCard(stats([]), PAGE, plainWords)).toMatchObject({ ok: false, reason: "shape" });
    expect(buildCard(stats(Array.from({ length: 5 }, () => ["Rate", "4.25%"])), PAGE, plainWords)).toMatchObject({ ok: false, reason: "shape" });
    expect(buildCard(stats([["only a label"]]), PAGE, plainWords)).toMatchObject({ ok: false, reason: "shape" });
    expect(buildCard({ kind: "table", title: "t", page: 1, rows: [["a", "b"], ["4.25%"]] }, PAGE, plainWords)).toMatchObject({ ok: false, reason: "shape" });
    expect(buildCard({ kind: "bar", title: "t", page: 1, rows: [["a", "4.25"]] }, PAGE, plainWords)).toMatchObject({ ok: false, reason: "shape" });
    expect(
      buildCard(
        {
          kind: "bar",
          title: "t",
          page: 1,
          rows: [
            ["a", "lots"],
            ["b", "4.25"],
          ],
        },
        PAGE,
        plainWords,
      ),
    ).toMatchObject({ ok: false, reason: "figures" });
    expect(buildCard({ kind: "pie", title: "t", page: 1, rows: [] }, PAGE, plainWords)).toMatchObject({ ok: false, reason: "shape" });
    expect(buildCard("a card", PAGE, plainWords)).toMatchObject({ ok: false, reason: "shape" });
    expect(buildCard(stats([["Rate", ""]]), PAGE, plainWords)).toMatchObject({ ok: false, reason: "words" });
    expect(buildCard({ ...stats([["Rate", "4.25%"]]), title: "  " }, PAGE, plainWords)).toMatchObject({ ok: false, reason: "words" });
  });

  it("refuses a block past the card's size", () => {
    const cell = "4.25% ".repeat(12).trim();
    const rows = [["a", "b", "c", "d", "e", "f"], ...Array.from({ length: 12 }, () => Array.from({ length: 6 }, () => cell))];
    const built = buildCard({ kind: "table", title: "Big", page: 1, rows }, PAGE, plainWords);
    expect(built).toMatchObject({ ok: false, reason: "size" });
    expect(FEED_CARD_UI_MAX).toBe(1500);
  });
});
