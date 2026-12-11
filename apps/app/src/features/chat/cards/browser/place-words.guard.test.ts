// Where a browser task runs is worded by `placeNamed` (core/browser/names.ts) alone: Sylo's own browser only for a run whose place is `cloud`, the person's Chrome
// for `chrome`, and "the browser" while it is not known (client protocol, rule 766; pilot bug L). A surface that calls `browserName(name)` itself names Sylo's own
// browser for a run in the person's Chrome, so this scans the whole app for the call and allows only the places that mean the cloud's browser on purpose.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
};
const SRC = filePathOf(new URL("../../../../", import.meta.url));

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(`${path}/`);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

/** The files that may call `browserName(` and why: each means Sylo's own browser, never a run's place. */
const MEANS_THE_CLOUD = new Map([
  ["core/browser/names.ts", "placeNamed itself words the cloud's browser"],
  ["core/pairing/model-name.ts", "a browser being paired is named by what it says of itself, not a run"],
  ["core/pairing/words.ts", "the same: a browser being paired"],
  ["features/mepedia/ImportFetch.tsx", "the import's sketch is a playback in Sylo's own browser by design"],
  ["features/sylo/computers.ts", "the cloud computer's own browser row"],
  ["features/sylo/ComputersTab.tsx", "the hint of a tile whose place is the cloud"],
  ["features/chat/browser/takeover/TakeoverScreen.tsx", "the fallback after `chrome ?? unnamed`, which means a known cloud place"],
]);

describe("a surface that words a browser task's place", () => {
  const files = walk(SRC).map((path) => ({ rel: path.slice(SRC.length), text: fs.readFileSync(path, "utf8") }));

  it("calls browserName only where the cloud's browser is meant", () => {
    const calls = files.filter(({ text }) => /\bbrowserName\(/.test(text)).map(({ rel }) => rel);
    expect(calls.filter((rel) => !MEANS_THE_CLOUD.has(rel))).toEqual([]);
  });

  it("keeps the allowlist honest: every file on it still calls browserName", () => {
    for (const rel of MEANS_THE_CLOUD.keys()) {
      expect(files.find((file) => file.rel === rel)?.text, rel).toMatch(/\bbrowserName\(/);
    }
  });

  it.each([
    "features/chat/cards/browser/handoff-note.ts",
    "features/chat/cards/requests/SignInCard.tsx",
    "features/chat/cards/requests/checkout-line.ts",
    "features/chat/browser/LiveBrowserScreen.tsx",
    "features/background/preview-place.ts",
  ])("%s words the place through placeNamed", (rel) => {
    expect(files.find((file) => file.rel === rel)?.text, rel).toContain("placeNamed(");
  });
});
