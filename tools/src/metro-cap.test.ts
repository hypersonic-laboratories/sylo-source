import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

// A hosted runner's slice is 10 GiB and Metro starts a worker per core: an export with no worker cap got the staging job's runner killed twice.
describe("the CI exports cap Metro", () => {
  it("eas-ship.sh caps the workers and the heap before eas update", () => {
    const script = read("../../apps/app/scripts/eas-ship.sh");
    expect(script).toMatch(/export SYLO_METRO_MAX_WORKERS="\$\{SYLO_METRO_MAX_WORKERS:-[1-4]\}"/);
    expect(script).toMatch(/NODE_OPTIONS="--max-old-space-size=[1-5]\d{3}/);
  });
  it("metro.config.js applies the cap", () => {
    expect(read("../../apps/app/metro.config.js")).toMatch(/process\.env\.SYLO_METRO_MAX_WORKERS[\s\S]*config\.maxWorkers = metroMaxWorkers/);
  });
});
