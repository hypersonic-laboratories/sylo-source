// The closing line 'Stopped "<title>", as you asked.' is the person's own Stop or Not now, and nothing else's: no stop cause is defaulted to it. Node only (it reads
// the sources), so the edge's workerd run leaves it out.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]): string => readFileSync(join(here, ...parts), "utf8");

test("no stop cause is defaulted to the person's: \"person\" is written only where a device's Stop is mapped", () => {
  for (const [name, text] of [
    ["runs.ts", read("runs.ts")],
    ["routine-runs.ts", read("..", "..", "..", "apps", "edge", "src", "routine-runs.ts")],
  ] as const) {
    expect(text, name).not.toMatch(/cause: StopCause = "person"/);
    expect(text, name).not.toMatch(/stopCause \?\? "person"/);
  }
  const sylo = read("..", "..", "..", "apps", "edge", "src", "sylo.ts");
  expect(sylo).toMatch(/STOP_CAUSE[\s\S]*?frame: "person"[\s\S]*?held_frame: "person"/);
  // The one place a stop's cause becomes "person": no other `stop(..., "person")` call in the edge.
  expect(sylo.match(/\.stop\([^)]*"person"\)/g) ?? []).toEqual([]);
});
