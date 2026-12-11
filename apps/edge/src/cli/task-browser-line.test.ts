// A lab task has `sylo browser` on its line, leased at its first call; the default mode's plain task has none, and production offers none of it.
import { describe, expect, test } from "vitest";
import type { Deployment } from "../env.ts";
import { commandLineFor, taskHasComputer, taskLineIsBrowser } from "./catalog.ts";

describe("a task's command line", () => {
  test.for<[Deployment | undefined, boolean, boolean]>([
    ["staging", true, true],
    ["local", true, true],
    ["staging", false, false],
  ])("%s, a task on the browser line: %s, has sylo browser: %s", ([deployment, inBrowser, offered]) => {
    const line = commandLineFor(deployment, { hands: false, ledger: inBrowser, inBrowser });
    expect(line.catalog.namespaces.some((namespace) => namespace.name === "browser")).toBe(offered);
    expect(line.index().includes("browser:")).toBe(offered);
  });

  test("a plain task of a mode that leases a browser runs on the browser line, and one of a mode that does not keeps its own", () => {
    expect(taskLineIsBrowser({ lazyBrowser: {} })).toBe(true);
    expect(taskLineIsBrowser({ browser: {} })).toBe(true);
    expect(taskLineIsBrowser({})).toBe(false);
  });

  test("every task has sylo computer", () => {
    expect(taskHasComputer({ browser: {} })).toBe(true);
    expect(taskHasComputer({})).toBe(true);
  });
});
