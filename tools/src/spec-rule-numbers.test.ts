// Every spec's top-level rules are numbered once. A merge that carries a section in twice (a squash landed after a branch merged the same
// commits) has no conflict to show it and no test to fail, and the spec then holds one rule number twice.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SPECS = fileURLToPath(new URL("../../docs/specs/", import.meta.url));
const names = readdirSync(SPECS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((name) => {
    try {
      readFileSync(`${SPECS}${name}/v1.md`);
      return true;
    } catch {
      return false;
    }
  });

/** The rule numbers that occur more than once, outside code fences, each with the lines it starts on. */
function repeated(text: string): Record<string, number[]> {
  const seen = new Map<string, number[]>();
  let fenced = false;
  text.split("\n").forEach((line, index) => {
    if (/^\s*```/u.test(line)) {
      fenced = !fenced;
    }
    const match = fenced ? null : /^(\d+)\. \*\*/u.exec(line);
    if (match?.[1] !== undefined) {
      seen.set(match[1], [...(seen.get(match[1]) ?? []), index + 1]);
    }
  });
  return Object.fromEntries([...seen].filter(([, lines]) => lines.length > 1));
}

describe("the specs' rule numbers", () => {
  it("finds the specs", () => {
    expect(names.length).toBeGreaterThan(5);
    expect(names).toContain("device-host");
  });

  it("notices a number that comes twice", () => {
    expect(repeated("1. **A.** x\n2. **B.** y\n1. **A again.** z\n")).toEqual({ "1": [1, 3] });
  });

  for (const name of names) {
    it(`${name}: no top-level rule number is used twice`, () => {
      expect(repeated(readFileSync(`${SPECS}${name}/v1.md`, "utf8"))).toEqual({});
    });
  }
});
