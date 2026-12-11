import { describe, expect, it } from "vitest";

import { messageBlock } from "./writing.ts";

describe("messageBlock", () => {
  it("writes a block your Sylo laid out as its plain text, and the person's words as written", () => {
    // biome-ignore lint/security/noSecrets: a block's statements, which only look random.
    const text = 'Two options.\n```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Hold easyJet"), Button("Other days")])\n```';
    const sylo = messageBlock({ from: "sylo", at: Date.UTC(2026, 9, 15, 9), text, name: "Juno" });
    expect(sylo).toContain("You can say: Hold easyJet, Other days");
    expect(sylo).not.toContain("sylo-ui");
    const yours = messageBlock({ from: "person", at: Date.UTC(2026, 9, 15, 9), text: "```sylo-ui\nroot = x\n```", name: "Juno" });
    expect(yours).toContain("```sylo-ui");
  });
});
