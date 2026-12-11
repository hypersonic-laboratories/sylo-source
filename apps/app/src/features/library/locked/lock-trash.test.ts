import { describe, expect, it } from "vitest";

import { splitTrash } from "./lock-trash";

const at = 1;
const entry = (id: string, parent?: string, trashed?: number) =>
  ({ id, kind: id.startsWith("d") ? "folder" : "file", name: id, size: 0, at, ...(parent ? { parent } : {}), ...(trashed ? { trashed } : {}) }) as const;

describe("Locked's Trash", () => {
  it("lists trash roots newest first and keeps them, and what is under a trashed folder, out of the live view", () => {
    const entries = [entry("dtrips"), entry("fa", "dtrips"), entry("dold", undefined, 5), entry("fb", "dold"), entry("fc", undefined, 9), entry("fd")];
    const { live, roots } = splitTrash(entries);
    expect(roots.map((e) => e.id)).toEqual(["fc", "dold"]);
    expect(live.map((e) => e.id)).toEqual(["dtrips", "fa", "fd"]);
  });
});
