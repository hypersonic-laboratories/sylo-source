/**
 * The web document's second line of defence against synthetic weight. The first is core/theme/inter-faces.ts: Inter is one family with real weight descriptors
 * (font-faces.guard.test.ts). The names expo-font registers with no weight (Inter-SemiBold and its kin, core/theme/tokens.ts) still exist for the few places that spell
 * a face by name, and WebKit (the desktop shell's webview on a Mac, and Safari) draws a synthetic bold over one of those asked for a heavier weight than it
 * has. `font-synthesis` off for weight, in the one stylesheet both the web and the desktop load, closes that; slanted style stays synthesized (Inter has no
 * italic file, and a reply's emphasis needs one).
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

const html = fs.readFileSync(filePathOf(new URL("../../public/index.html", import.meta.url)), "utf8");

describe("the web document's font synthesis", () => {
  it("turns synthetic weight off on the root, where every text inherits it", () => {
    const rule = html.match(/html,\s*body\s*\{\s*font-synthesis:\s*([^;}]*);/);
    expect(rule, "public/index.html: `html, body { font-synthesis: ... }`").not.toBeNull();
    const kept = (rule?.[1] ?? "").trim().split(/\s+/);
    expect(kept).not.toContain("weight");
    expect(kept).not.toContain("none");
    expect(kept).toContain("style");
  });

  it("keeps the grayscale smoothing both engines share", () => {
    expect(html).toContain("-webkit-font-smoothing: antialiased");
  });
});
