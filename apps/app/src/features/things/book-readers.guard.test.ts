/**
 * Which files read the run book whole (`useRuns((s) => s.book)`). The book is a new object for every step of every task, so a whole-book reader draws
 * again for each: fine for a screen that shows every task, and what locked the chat on a phone when the chat's screen, each message's caption and the
 * sidebar's apps list did it. Those read one value through `useBook` (./run-link.ts). A new whole-book reader is added here on purpose, never on the chat.
 */
import { expect, test } from "vitest";

// the app's tests have no Node types: the few calls this makes, typed here (as design/idle-loops.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL, encoding: "utf8"): string;
  readdirSync(path: URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};

const SRC = new URL("../../", import.meta.url);
const WHOLE = /useRuns\(\s*\(\s*(\w+)\s*\)\s*=>\s*\1\.book\s*\)/;

/** Every source file under `dir` that reads the book whole, by its path under src. */
function wholeReaders(dir: URL, rel = ""): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : wholeReaders(new URL(`${entry.name}/`, dir), `${rel}${entry.name}/`);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return WHOLE.test(fs.readFileSync(new URL(entry.name, dir), "utf8")) ? [`${rel}${entry.name}`] : [];
  });
}

test("the run book is read whole only by the screens that show every task", () => {
  // the store's own header shows the read as an example
  const readers = wholeReaders(SRC)
    .filter((path) => path !== "features/things/run-link.ts")
    .sort();
  expect(readers).toEqual([
    "features/apps/building.ts",
    "features/background/TaskDetail.tsx",
    "features/background/source.ts",
    "features/chat/browser/LiveBrowserScreen.tsx",
    "features/chat/browser/use-session-turn.ts",
    "features/chat/needs/use-needs.ts",
    "features/things/live.ts",
    "features/today/live.ts",
  ]);
});
