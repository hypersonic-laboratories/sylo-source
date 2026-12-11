/**
 * Every Connectors card that offers Cancel while a connection waits on the provider's page must also offer Connect again once the wait has been quiet for about a
 * minute: the line says "Cancel, or connect again", so a card with only Cancel promises what it cannot do (the Featured cards). A card that
 * shows `row.cancel` handles `row.again` too, and the screen hands each of them the same action.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "../../ui/headlessChrome.ts";

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");

describe("a quiet wait offers Connect again wherever it offers Cancel", () => {
  it("the Featured cards offer it beside Cancel, and end the wait before asking again", () => {
    const cards = read("./FeaturedConnectors.tsx");
    expect(cards).toContain("row.again");
    expect(cards).toContain("label={t`Connect again`}");
    expect(cards).toContain("onAgain(row.provider)");
  });

  it("the screen gives the list rows and the Featured cards one action that cancels first, then asks again", () => {
    const screen = read("./ConnectorsScreen.tsx");
    expect(screen).toMatch(/const connectAgain = \(provider: string\) => \{\s*source\.cancel\(\);\s*connectProvider\(provider\);\s*\}/);
    expect(screen).toContain("onAgain={connectAgain}");
    const row = read("./ConnectorRow.tsx");
    expect(row).toMatch(/const again = \(\) => \{\s*source\.cancel\(\);\s*connectProvider\(row\.provider\);\s*\}/);
    expect(row).toContain("onAgain: again");
  });

  it("every screen that draws a connect row's Cancel draws its Connect again", () => {
    for (const file of [
      "./ConnectorsScreen.tsx",
      "./ConnectorRow.tsx",
      "./FeaturedConnectors.tsx",
      "../onboarding/connect/ProviderRow.tsx",
      "./ConnectorDetailScreen.tsx",
    ]) {
      const source = read(file);
      if (/\.cancel\b|onCancel|detail\.add\.cancel/.test(source)) {
        expect(source, file).toMatch(/onAgain|\.again/);
      }
    }
  });
});
