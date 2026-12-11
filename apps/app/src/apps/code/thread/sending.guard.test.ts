import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string): string => fs.readFileSync(`${filePathOf(new URL("./", import.meta.url))}${name}`, "utf8");

/**
 * A message the computer has not answered yet is on its way, never "Not sent": the answer to one a session holds for Allow comes after the five seconds a message in doubt
 * is given, and the row showed "Not sent · Retry" for a moment before Allow. Only words in doubt (the answer was lost) are counted against that bound.
 */
describe("the foot of a message on its way", () => {
  it("counts the bound for Not sent from words in doubt alone, in the chat's bubble", () => {
    for (const file of ["../../../features/chat/Messages.tsx"]) {
      const call = read(file)
        .split("\n")
        .find((line) => line.includes("useUnconfirmed("));
      expect(call, file).toBeDefined();
      expect(call, file).toContain('item.doubt?.how === "checking"');
      expect(call, file).not.toMatch(/\|\|/);
    }
  });

  it("never counts a clock against words the coding thread is still checking: Not sent there is a verdict, not a wait", () => {
    const own = read("OwnBubble.tsx");
    expect(own).not.toContain("useUnconfirmed");
    expect(own).not.toContain("NOT_SENT_AFTER_MS");
  });
});
