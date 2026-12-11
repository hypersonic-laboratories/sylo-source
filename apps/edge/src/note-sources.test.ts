// What a stored note payload says of where it came from (`readWeights`): the one reader of a kept source, as every other kept record uses it.
import { UNREADABLE_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { readWeights } from "./note-sources.ts";

describe("readWeights", () => {
  it("reads a note's kept source: none for none, the source it holds, and your Sylo's conversation for one this version cannot read", () => {
    const kept = { app: "a-notes", by: "app", action: "save" } as const;
    expect(readWeights({}).source).toBeUndefined();
    expect(readWeights({ source: kept }).source).toEqual(kept);
    for (const stored of [{ app: "chat", by: "person", future: 1 }, "person", null]) {
      expect(readWeights({ source: stored }).source, JSON.stringify(stored)).toEqual(UNREADABLE_SOURCE);
    }
  });
});
