import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A model app at a private-network address the person typed (home spec, rule 74) is reached by the Sylo desktop app's own process. macOS asks the person once before
// an app talks to another computer on their network, and shows the app's own words from its Info.plist: with none, the keeper's forward to that address fails
// without a word to the person. This holds those words in the bundle's plist, plain and in Sylo's voice.
const PLIST = readFileSync(fileURLToPath(new URL("../../apps/desktop/src-tauri/macos/Info.plist", import.meta.url)), "utf8");

describe("the Mac app's Info.plist", () => {
  it("says why it reaches a computer on the person's network, in the key macOS shows when it asks", () => {
    const [found] = [...PLIST.matchAll(/<key>NSLocalNetworkUsageDescription<\/key>\s*<string>([^<]+)<\/string>/gu)];
    if (found === undefined) {
      throw new Error("the local-network usage description is missing from macos/Info.plist");
    }
    const words = found[1] ?? "";
    expect(words).toContain("model app you chose");
    expect(words).not.toMatch(/nothing else|only|no other/iu); // programs Sylo runs keep their own network access, so it never promises less than it connects to
    expect(words).not.toMatch(/agent|assistant|bot|server|host|self-hosted|—/iu);
  });
});
