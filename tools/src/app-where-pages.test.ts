import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Where your Sylo lives: while the computer is Coming soon, every page under /where but the choice is hidden (features/onboarding/hidden.ts).
// A page added there later must be on the list, or a typed address would open a setup no computer can finish.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));

/** COMPUTER_PAGES as features/onboarding/where/route.ts writes it. */
function computerPages(): string[] {
  const source = readFileSync(`${APP}features/onboarding/where/route.ts`, "utf8");
  const list = source.split("export const COMPUTER_PAGES: readonly string[] = [")[1]?.split("]")[0] ?? "";
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
}

describe("the pages under /where", () => {
  it("are the choice and the computer's setup pages, each of which the Coming soon build hides", () => {
    const pages = readdirSync(`${APP}app/(onboarding)/where/`)
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => file.replace(/\.tsx$/, ""));
    expect(pages).toContain("index");
    expect(computerPages().length).toBeGreaterThan(0);
    expect(pages.filter((page) => page !== "index").sort()).toEqual(computerPages().sort());
  });
});
