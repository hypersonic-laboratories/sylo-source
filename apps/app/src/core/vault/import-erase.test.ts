// The export file may be deleted from the app only when everything in it is in the Vault: whatever was left out is still only in the file.
import { describe, expect, it } from "vitest";
import { type ImportPlatform, importPicked, nothingLeftOut } from "./import-file.ts";
import type { ImportReport, VaultCore } from "./vault-core.ts";

const NONE: ImportReport["counts"] = {
  logins: 0,
  codes: 0,
  other: 0,
  notWebsite: 0,
  unreadable: 0,
  neverFill: 0,
  duplicate: 0,
  codesUnreadable: 0,
  restored: 0,
  noPassword: 0,
  codesSkipped: 0,
  secondPassword: 0,
  secondNote: 0,
  fields: 0,
  heldUnreadable: 0,
  merged: 0,
  repeated: 0,
  rows: 0,
};

function importing(report: ImportReport): Promise<Awaited<ReturnType<typeof importPicked>>> {
  const vault = { importFile: async () => ({ ok: true, report }) } as unknown as VaultCore;
  const platform: ImportPlatform = { pick: async () => ({ uri: "pick:7", handle: "7" }), discard: async () => undefined, erase: async () => true };
  return importPicked(vault, platform);
}

describe("deleting the export file", () => {
  it("is offered when every row and field was kept or already in the Vault (a second password kept as a login of its own is kept)", async () => {
    const done = await importing({
      counts: { ...NONE, logins: 4, codes: 2, duplicate: 3, restored: 1, noPassword: 1, secondPassword: 2 },
      unsaved: 0,
      unsavedCodes: 0,
      records: 0,
    });
    expect(done.ok && done.erase).toBeTypeOf("function");
    expect(done.ok && done.keepFile).toBeUndefined();
  });

  it.each(["other", "notWebsite", "unreadable", "neverFill", "codesUnreadable", "codesSkipped", "fields"] as const)(
    "is not offered when %s was left out, and the person is told to keep the file",
    async (left) => {
      const report = { counts: { ...NONE, logins: 4, [left]: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 };
      const done = await importing(report);
      expect(nothingLeftOut(report)).toBe(false);
      expect(done.ok && done.erase).toBeUndefined();
      expect(done.ok && done.keepFile).toBe(true);
    },
  );

  it("is not offered when a record wasn't saved", async () => {
    const done = await importing({ counts: { ...NONE, logins: 4 }, unsaved: 1, unsavedCodes: 0, records: 0 });
    expect(done.ok && done.erase).toBeUndefined();
  });

  it("is not offered when an authenticator code wasn't saved, though every login was: the file holds the only copy of its key", async () => {
    const report = { counts: { ...NONE, logins: 4, codes: 2 }, unsaved: 0, unsavedCodes: 1, records: 6 };
    const done = await importing(report);
    expect(nothingLeftOut(report)).toBe(false);
    expect(done.ok && done.erase).toBeUndefined();
    expect(done.ok && done.keepFile).toBe(true);
  });

  it("is offered when no login and no code is left unsaved, with codes among what was kept", async () => {
    const report = { counts: { ...NONE, logins: 4, codes: 2 }, unsaved: 0, unsavedCodes: 0, records: 6 };
    expect(nothingLeftOut(report)).toBe(true);
    const done = await importing(report);
    expect(done.ok && done.erase).toBeTypeOf("function");
  });

  it("is never offered or refused where the file is not the person's own (a phone's cache copy)", async () => {
    const vault = {
      importFile: async () => ({ ok: true, report: { counts: { ...NONE, fields: 2 }, unsaved: 0, unsavedCodes: 0, records: 0 } }),
    } as unknown as VaultCore;
    const done = await importPicked(vault, { pick: async () => ({ uri: "file:///cache/a.csv" }), discard: async () => undefined });
    expect(done.ok && done.erase).toBeUndefined();
    expect(done.ok && done.keepFile).toBeUndefined();
  });
});
