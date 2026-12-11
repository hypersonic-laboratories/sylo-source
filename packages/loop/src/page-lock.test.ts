import { SYLO_GUIDE } from "@sylo/mepedia/seed-guide";
import { describe, expect, it } from "vitest";

import { canonicalPart, checkLocked } from "./page-lock.ts";
import { PageRefused } from "./store.ts";

const ids = Object.fromEntries(Object.keys(SYLO_GUIDE.notes).map((key, i) => [key, i + 1]));
const canonical = SYLO_GUIDE.article(ids) ?? "";
const withSection = SYLO_GUIDE.article(ids, [{ id: 90, text: "Jack builds Sylo." }]) ?? "";
const page = { article: withSection };
const refused = (run: () => void) => {
  try {
    run();
  } catch (error) {
    return error instanceof PageRefused ? error.code : "other";
  }
  return undefined;
};

describe("the locked Sylo page", () => {
  const address = SYLO_GUIDE.address;

  it("is the seed's to write: the canonical text, and the personal section after it", () => {
    expect(refused(() => checkLocked(address, page, canonical.replace("personal AI", "AI"), { outside: false, by: "sylo", system: true }))).toBeUndefined();
    expect(refused(() => checkLocked(address, undefined, canonical, { outside: false, by: "sylo", system: true }))).toBeUndefined();
  });

  it("is not rewritten by an import or by the article writer, nor made by them", () => {
    for (const by of ["import", "sylo"] as const) {
      expect(refused(() => checkLocked(address, page, "Sylo is a concept that is Jack's project.[^n1]", { outside: false, by }))).toBe("locked");
      expect(refused(() => checkLocked(address, page, withSection.replace("personal AI", "AI"), { outside: false, by }))).toBe("locked");
      expect(refused(() => checkLocked(address, undefined, canonical, { outside: false, by }))).toBe("locked");
    }
  });

  it("lets the person's own facts under You and Sylo change, as they may edit them, and the canonical text stays exactly as it was", () => {
    const edited = withSection.replace("Jack builds Sylo.", "Jack builds Sylo, and tests it every week.");
    expect(refused(() => checkLocked(address, page, edited, { outside: false, by: "you" }))).toBeUndefined();
    expect(refused(() => checkLocked(address, page, canonical, { outside: false, by: "you" }))).toBeUndefined();
    expect(canonicalPart(edited)).toBe(canonicalPart(canonical));
  });

  it("is a rule of one address: any other page is written as before", () => {
    expect(refused(() => checkLocked("concept/sylo-product", page, "anything", { outside: false, by: "import" }))).toBeUndefined();
    expect(refused(() => checkLocked("concept/your-sylo", page, "anything", { outside: false, by: "sylo" }))).toBeUndefined();
  });
});
