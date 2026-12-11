// Every fixed slot Code keeps was called `remote-*` before the rename: its keeper names the old slot, so what a person kept (marks, words, places) moves across once.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (f: string) => fs.readFileSync(filePathOf(new URL(`./${f}`, import.meta.url)), "utf8");

describe("the slots that were renamed from remote to code", () => {
  for (const [file, name] of [
    ["kept.ts", "kept"],
    ["listKept.ts", "list"],
    ["marksKept.ts", "marks"],
    ["modelsKept.ts", "models"],
    ["readStateKept.ts", "read"],
    ["task-kept.ts", "tasks"],
    ["wordsKept.ts", "words"],
  ] as const) {
    it(`${name} is read from remote-${name} once`, () => {
      expect(read(file)).toContain(`renamedFrom: "remote-${name}"`);
    });
  }
});
