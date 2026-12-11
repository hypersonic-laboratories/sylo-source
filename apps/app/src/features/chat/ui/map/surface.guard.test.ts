import { describe, expect, it } from "vitest";

import { readFileSync } from "../../../../ui/headlessChrome";

// The surfaces are native views a node test cannot mount, so this reads the wiring a revert would break: on Android a pin's tap comes from the map's own hit test
// (the Marker's onPress), since React's touch search never reaches a view MapLibre moved into its own wrapper; on the web the pin's foot stands on its point.
const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe("a tap on a pin selects its spot on every surface", () => {
  it("is the Marker's own press on Android, with the pin's Pressable out of the touch search", () => {
    const android = source("./MapSurface.android.tsx");
    expect(android).toContain("onPress={() => onPin(point.index)}");
    expect(android).toContain('<View pointerEvents="none">{renderPin(point.index)}</View>');
  });

  it("reaches the card's selection from every surface's map", () => {
    const card = source("../UiMap.tsx");
    expect(card).toContain("onPin={onSelect}");
    expect(card).toContain("onSelect={(i) => go(i, true)}");
    expect(source("./surface.ts")).toContain("readonly onPin: (index: number) => void;");
    // the strip selects the card it rests on, not each it passes on the way to a pin's (./model `restingCard`)
    expect(card).toContain("() => restingCard(offset.get(), step, last, farthest.get()),");
    expect(card).toContain("index >= 0 && index !== was");
  });

  it("stands a web pin on its foot and the anchor on its middle, not on their top left corners", () => {
    const web = source("./MapSurface.web.tsx");
    expect(web).toContain("left: at.x - PIN_WIDTH / 2, top: at.y - PIN_HEIGHT");
    expect(web).toContain("- ANCHOR_SIZE / 2");
  });
});
