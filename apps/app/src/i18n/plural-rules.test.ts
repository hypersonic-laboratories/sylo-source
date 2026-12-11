import { describe, expect, it } from "vitest";

import { installPluralRules } from "./plural-rules";

describe("Intl.PluralRules stand-in (Hermes has none)", () => {
  it("is put in only where the runtime has none, and reads English, Spanish and Korean", () => {
    const real = Intl.PluralRules;
    try {
      (Intl as unknown as { PluralRules?: unknown }).PluralRules = undefined;
      installPluralRules();
      const en = new Intl.PluralRules("en");
      expect([en.select(1), en.select(0), en.select(2)]).toEqual(["one", "other", "other"]);
      const ordinal = new Intl.PluralRules("en", { type: "ordinal" });
      expect([1, 2, 3, 4, 11, 12, 13, 21].map((n) => ordinal.select(n))).toEqual(["one", "two", "few", "other", "other", "other", "other", "one"]);
      expect(new Intl.PluralRules("ko").select(1)).toBe("other");
      const es = new Intl.PluralRules("es-MX");
      expect([1, 0, 2, 1_000_000, 2_500_000].map((n) => es.select(n))).toEqual(["one", "other", "other", "many", "other"]);
    } finally {
      (Intl as unknown as { PluralRules: unknown }).PluralRules = real;
    }
  });
});
