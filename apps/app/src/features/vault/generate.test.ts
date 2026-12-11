// The suggested password: its shape, its required classes, and that it differs each time.
import { describe, expect, it } from "vitest";

import { suggestPassword } from "./generate";

describe("suggestPassword", () => {
  it("is three groups of six with a capital and a digit", () => {
    for (let run = 0; run < 200; run += 1) {
      const password = suggestPassword();
      expect(password).toMatch(/^[a-zA-Z2-9]{6}-[a-zA-Z2-9]{6}-[a-zA-Z2-9]{6}$/);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[2-9]/);
    }
  });

  it("has exactly one capital and one digit", () => {
    for (let run = 0; run < 200; run += 1) {
      const password = suggestPassword();
      expect(password.match(/[A-Z]/g)).toHaveLength(1);
      expect(password.match(/[2-9]/g)).toHaveLength(1);
    }
  });

  it("leaves out the letters and digits that look alike", () => {
    const seen = new Set<string>();
    for (let run = 0; run < 200; run += 1) for (const each of suggestPassword()) seen.add(each);
    for (const bad of ["0", "1", "O", "I", "l"]) expect(seen.has(bad)).toBe(false);
  });

  it("differs each time", () => {
    const all = new Set(Array.from({ length: 100 }, () => suggestPassword()));
    expect(all.size).toBe(100);
  });
});
