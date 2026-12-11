import { describe, expect, it } from "vitest";

import { plainText, quoteOf, syloBubbleLabel } from "./reply";

const REPLY =
  'easyJet is cheaper with a bag.\n```sylo-ui\nroot = Stack([t, b])\nt = Table([["", "Ryanair", "easyJet"], ["Price", "£48", "£61"]])\nb = Buttons([Button("Hold easyJet")])\n```';

describe("a laid-out reply's words", () => {
  it("copies, shares and quotes as the block's plain text, never its statements", () => {
    const words = plainText(REPLY);
    expect(words).toContain("easyJet is cheaper with a bag.");
    expect(words).toContain("£48");
    expect(words).toContain("You can say: Hold easyJet");
    expect(words).not.toMatch(/sylo-ui|root =|Stack\(/);
    expect(quoteOf(REPLY)).not.toContain("root =");
  });

  it("is said by a screen reader as its words", () => {
    expect(syloBubbleLabel("Juno", REPLY)).toMatch(/^Juno: easyJet is cheaper/);
    expect(syloBubbleLabel("Juno", REPLY)).not.toContain("Buttons(");
  });
});
