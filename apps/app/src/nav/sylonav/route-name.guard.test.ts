// The bar switches the navigator by the route's name (Drive's id is `library`, its route `drive`): a switch by id would land on a route that is gone.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

// the app's tests have no Node types: the few calls this makes, typed here (as layout-source.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const bar = fs.readFileSync(`${filePathOf(new URL("useBar.ts", import.meta.url))}`, "utf8");

describe("the bar's switch", () => {
  it("names the route by its segment, never by the app's id", () => {
    expect(bar).toContain("routeNameOf(id)");
    expect(bar).not.toMatch(/switchTab\(id\b/);
    expect(bar).not.toMatch(/useTabTrigger\(\{ name: TABS\[0\]\.id/);
  });
});
