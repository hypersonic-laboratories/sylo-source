import { describe, expect, it } from "vitest";
import { readFileSync } from "../../ui/headlessChrome";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe("every card on the thread is one width", () => {
  it("is the width a reply's bubble goes", () => {
    // read, not imported: the style file pulls react-native, which a node test does not parse
    expect(read("./card-hold.ts")).toMatch(/export const cardHold = \{ alignSelf: "stretch", \.\.\.bubbleCapFor\("them"/);
  });

  it("is the holder of the cards of a reply and of a turn, with no cap of a card's own", () => {
    expect(read("./SyloParts.tsx")).toContain("style={cardHold}");
    expect(read("./Messages.tsx").match(/\bcardHold\b/g)?.length).toBeGreaterThanOrEqual(6);
    for (const file of ["./cards/CardShell.tsx", "./ui/UiHeadsUp.tsx", "./ui/UiQuote.tsx", "./ui/UiPicks.tsx"]) {
      expect(read(file), file).not.toMatch(/maxWidth: (CARD_MAX|PANEL_MAX)/);
    }
  });
});
