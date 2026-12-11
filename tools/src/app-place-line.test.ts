// The Morning plan's place line (client protocol, rule 994), read from its source: only a routine that lists a place draws the line, it reads no
// sample store itself, it offers a way to change the place and back to the connection's guess in plain words, and it sits on the routine's page.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ROUTINES = "apps/app/src/features/routines";
const read = (file: string) => readFileSync(join(ROOT, ROUTINES, file), "utf8");

describe("the place line", () => {
  const line = read("PlaceLine.tsx");

  it("draws nothing for a routine that lists no place, and reads no sample store itself", () => {
    expect(line).toContain("source.place === undefined ? null :");
    expect(line).not.toMatch(/\bMOCK\b|from "\.\/sample"/);
  });

  it("offers Change, Save and a way back to the connection's guess, in plain words", () => {
    for (const words of ["Change", "Save", "Use my connection"]) {
      expect(line).toContain(`label={t\`${words}\`}`);
    }
    expect(line).not.toMatch(/\u2014|\bagent\b|\bassistant\b|\bbot\b/i);
  });

  it("is on the routine's page, after its times and words", () => {
    expect(read("RoutineSheet.tsx")).toContain("<PlaceLine routine={row.id} />");
  });
});
