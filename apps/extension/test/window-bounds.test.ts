// His real window's size and place never change: Sylo's own window is made at a size at creation (`#makeWindow`), and nothing in the extension moves or resizes a
// window afterwards, so an override on a tab (which changes the tab's layout only) never shows as a window that jumps.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const sources = readdirSync(SRC)
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name, text: readFileSync(join(SRC, name), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "") }));

describe("window bounds", () => {
  it("no call updates a window's size, place or state", () => {
    for (const { name, text } of sources) {
      // the one exception: a window found minimised, which draws no picture, is put back to normal and never focused (`#unhide` in views.ts)
      const unhide = /if \(window\.state === "minimized"\) \{\s*await chrome\.windows\.update\(tab\.windowId, \{ state: "normal", focused: false \}\);/;
      for (const call of text.replace(unhide, "").matchAll(/chrome\.windows\.update\(([^;]*)\)/g)) {
        expect(call[1], name).not.toMatch(/\b(width|height|left|top|state)\b/);
      }
    }
  });

  it("only #makeWindow passes bounds to chrome.windows.create", () => {
    const makers = sources.filter(({ text }) => /chrome\.windows\.create\(/.test(text)).map(({ name }) => name);
    expect(makers).toEqual(["debugger-cdp.ts"]);
    const own = sources.find(({ name }) => name === "debugger-cdp.ts")?.text ?? "";
    const outside = own.replace(/async #makeWindow\(\)[\s\S]*?\n {2}}\n/, "");
    expect(outside).not.toMatch(/chrome\.windows\.create\(/);
  });
});
