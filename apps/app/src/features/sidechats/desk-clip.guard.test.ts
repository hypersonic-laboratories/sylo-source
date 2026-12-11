import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// A sidebar put away slides out under the rail, and its text showed in the rail's strip ("r here." at the rail's edge): the panel is clipped to its own slot past the rail,
// whatever a child of it says about its visibility.
describe("the wide window's sidebar is clipped to its slot", () => {
  const src = readFileSync(new URL("./SideDrawer.web.tsx", import.meta.url), "utf8");

  it("has a slot that starts past the rail and clips what slides out of it", () => {
    expect(src).toMatch(/\.sd-desk-slot \{[^\n]*inset-inline-start: \$\{desk\.rail\}px;[^\n]*overflow: hidden;/);
  });
  it("draws the panel inside that slot", () => {
    expect(src).toMatch(/<div className="sd-desk-slot"[^>]*>\s*<nav\s+ref=\{nav\}\s+className="sd-desk"/);
    expect(src).toMatch(/\.sd-desk \{ position: absolute; top: 0; bottom: 0; inset-inline-start: 0;/);
  });
});
