import { describe, expect, it } from "vitest";

import { cleanUserText } from "./rows";

describe("a picture note in a person's words", () => {
  it("is taken out, whole, whether or not the program made the picture smaller", () => {
    expect(cleanUserText("[Image: source: /private/tmp/claude-501/p/s/images/1.png]")).toBe("");
    expect(cleanUserText("look [Image: source: /tmp/claude-1/a.webp] here")).toBe("look  here");
    const resized =
      "[Image: source: /private/tmp/claude-501/p/s/images/2.jpg, original 2145x1062, displayed at 2000x990. Multiply coordinates by 1.07 to map to original image.]";
    expect(cleanUserText(resized)).toBe("");
    expect(cleanUserText(`${resized} and words`)).toBe("and words");
  });

  it("leaves words that only look like one", () => {
    expect(cleanUserText("[Image: source: nothing]")).toBe("[Image: source: nothing]");
    expect(cleanUserText("[Image: source: /a/b.png, original words]")).toBe("[Image: source: /a/b.png, original words]");
  });
});
