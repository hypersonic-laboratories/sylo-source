/**
 * A thread's list opens at an offset that includes the room it keeps under the header. The header is measured after the first render, so a thread that mounted with a guess
 * laid its list out for one inset and moved it by the difference a frame later (a session come back to at its place, 20 pt at 1280). The header's last measured height starts the next one.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const chrome = fs.readFileSync(`${filePathOf(new URL("./", import.meta.url))}chrome.ts`, "utf8");

describe("the thread chrome", () => {
  it("starts from the height the header last measured, and the guess only before any was", () => {
    expect(chrome).toContain("useState(() => lastHeaderH ?? insets.top + 86)");
    expect(chrome).toMatch(/lastHeaderH = e\.nativeEvent\.layout\.height;\s*setHeaderH\(lastHeaderH\);/);
  });
});
