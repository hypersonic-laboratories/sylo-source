import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// Coming back to the app finds the keyboard down: a field left focused had Android raise the keyboard by itself at the resume, moving the list about 90 pt.
describe("the composer lets go of its field when the app goes to the background", () => {
  const src = readFileSync(new URL("./Composer.tsx", import.meta.url), "utf8");

  it("blurs the field on the background state, on the phone only", () => {
    const at = src.indexOf('state === "background"');
    expect(at).toBeGreaterThan(0);
    expect(src.slice(at - 260, at + 120)).toMatch(/if \(WEB\) return;[\s\S]*AppState\.addEventListener\("change"[\s\S]*localRef\.current\?\.blur\(\)/);
  });
  it("never asks for the focus back at the resume", () => {
    expect(src).not.toMatch(/state === "active"[\s\S]{0,120}\.focus\(\)/);
  });
});
