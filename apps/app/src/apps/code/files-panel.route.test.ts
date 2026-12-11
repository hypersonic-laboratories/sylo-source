import { describe, expect, it } from "vitest";

import { opensInPanel } from "./files-panel";
import { DEFAULTS } from "./settings";

const wide = { wide: true, picturesInPanel: DEFAULTS.picturesInPanel };

describe("where a file link opens", () => {
  it("a picture opens in the lightbox on a wide window by default", () => {
    expect(opensInPanel("shots/after.png", undefined, wide)).toBe(false);
    expect(opensInPanel("a.JPG", undefined, wide)).toBe(false);
  });

  it("a picture opens in the Files panel when the setting is on", () => {
    expect(opensInPanel("shots/after.png", undefined, { wide: true, picturesInPanel: true })).toBe(true);
  });

  it("other files and folders keep the panel on a wide window, and a phone never uses it", () => {
    expect(opensInPanel("docs/notes.md", undefined, wide)).toBe(true);
    expect(opensInPanel("docs", { folder: true }, wide)).toBe(true);
    expect(opensInPanel("shots/after.png", undefined, { wide: false, picturesInPanel: true })).toBe(false);
  });

  it("starts off", () => {
    expect(DEFAULTS.picturesInPanel).toBe(false);
  });
});
