import { describe, expect, it } from "vitest";
import { importWords } from "./import-words";

const NONE = {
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

describe("an import's summary", () => {
  it("says how many kept logins have no password, so a login that came without one is noticed", () => {
    expect(importWords({ counts: { ...NONE, logins: 5, noPassword: 3 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      ok: true,
      kept: "Read 0 entries. Kept 5 logins (3 with no password).",
    });
    expect(importWords({ counts: { ...NONE, logins: 1, noPassword: 1, codes: 2 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      kept: "Read 0 entries. Kept 1 login (1 with no password) and 2 authenticator codes.",
    });
    expect(importWords({ counts: { ...NONE, logins: 2 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({ kept: "Read 0 entries. Kept 2 logins." });
  });

  it("says how many passwords went to logins the Vault already held, and never calls those already in the Vault", () => {
    expect(importWords({ counts: { ...NONE, restored: 2, duplicate: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toEqual({
      ok: true,
      kept: "Read 0 entries. Kept 0 logins. Added 2 passwords to logins you already had.",
      leftOut: ["1 login was already in your Vault"],
    });
  });

  it("never tells a first import into an empty Vault that logins were already in it: a row the file repeats is a repeat, said as one", () => {
    // Fourteen rows repeat a login of the file, sixteen of those added something to it: none of them was in the Vault.
    expect(importWords({ counts: { ...NONE, rows: 1000, logins: 949, repeated: 14, merged: 16 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toEqual({
      ok: true,
      kept: "Read 1,000 entries. Kept 949 logins.",
      leftOut: ["30 entries repeat a login from this file (16 added something to it)"],
    });
    expect(importWords({ counts: { ...NONE, logins: 1, repeated: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      leftOut: ["1 entry repeats a login from this file"],
    });
    expect(importWords({ counts: { ...NONE, logins: 1, repeated: 2, duplicate: 3 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      leftOut: ["3 logins were already in your Vault", "2 entries repeat a login from this file"],
    });
  });

  it("says how many logins came with a second password for the same site and username, kept as logins of their own", () => {
    expect(importWords({ counts: { ...NONE, logins: 3, secondPassword: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      kept: "Read 0 entries. Kept 3 logins. 1 login has a second password for the same site and username, kept as a login of its own.",
      leftOut: [],
    });
    expect(importWords({ counts: { ...NONE, logins: 5, secondPassword: 2 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      kept: "Read 0 entries. Kept 5 logins. 2 logins have a second password for the same site and username, kept as logins of their own.",
    });
  });

  it("says how many logins were made beside one the Vault or the file had, with another note, so a second login is never a surprise", () => {
    expect(importWords({ counts: { ...NONE, logins: 4, secondNote: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      kept: "Read 0 entries. Kept 4 logins. 1 login is a second login for a site and username you already had, with another note, kept as a login of its own.",
    });
    expect(importWords({ counts: { ...NONE, logins: 4, secondNote: 3, secondPassword: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      kept: "Read 0 entries. Kept 4 logins. 1 login has a second password for the same site and username, kept as a login of its own. 3 logins are a second login for a site and username you already had, with another note, kept as logins of their own.",
    });
  });

  it("says how many logins in the Vault couldn’t be opened, and that the import went on without them", () => {
    expect(importWords({ counts: { ...NONE, logins: 9, heldUnreadable: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      leftOut: ["1 login in your Vault couldn’t be opened, so the file’s rows for it were kept as new logins"],
    });
    expect(importWords({ counts: { ...NONE, logins: 9, heldUnreadable: 2 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      leftOut: ["2 logins in your Vault couldn’t be opened, so the file’s rows for them were kept as new logins"],
    });
  });

  it("says when the key of a row that gave a held login its password was not added, so a key is never dropped in silence", () => {
    expect(importWords({ counts: { ...NONE, restored: 1, codesSkipped: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      leftOut: ["1 authenticator key for logins you already had wasn’t added"],
    });
    expect(importWords({ counts: { ...NONE, restored: 3, codesSkipped: 2 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({
      leftOut: ["2 authenticator keys for logins you already had weren’t added"],
    });
    expect(importWords({ counts: { ...NONE, restored: 3 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({ leftOut: [] });
  });

  it("says how many extra fields of the logins kept went nowhere, and to keep the export file when something was left out", () => {
    expect(
      importWords({ counts: { ...NONE, logins: 2, fields: 3 }, unsaved: 0, unsavedCodes: 0, records: 0 }).ok &&
        importWords({ counts: { ...NONE, logins: 2, fields: 3 }, unsaved: 0, unsavedCodes: 0, records: 0 }),
    ).toMatchObject({
      leftOut: ["3 extra fields on your logins weren’t imported"],
    });
    expect(importWords({ counts: { ...NONE, logins: 2, fields: 1 }, unsaved: 0, unsavedCodes: 0, records: 0 }, undefined, true)).toMatchObject({
      leftOut: ["1 extra field on your logins wasn’t imported", "Keep the export file: it still holds what was left out"],
    });
    expect(importWords({ counts: { ...NONE, logins: 2 }, unsaved: 0, unsavedCodes: 0, records: 0 })).toMatchObject({ leftOut: [] });
  });
});

describe("the summary of an import the person stopped", () => {
  const stopped = { counts: { ...NONE, logins: 6, codes: 1, rows: 10 }, unsaved: 3, unsavedCodes: 1, records: 10, stopped: true as const };

  it("says how many of the records were saved, counting a code that wasn't as unsaved, and that the same file adds the rest", () => {
    expect(importWords(stopped)).toEqual({
      ok: true,
      kept: "Stopped after saving 6 of 10.",
      leftOut: ["Import the same file again to add the rest: what is already saved is skipped", "Keep the export file: it still holds the rest"],
    });
  });

  it("never offers to delete the export file, even when it is given a way to", () => {
    const summary = importWords(stopped, async () => true);
    expect(summary).not.toHaveProperty("erase");
    expect(JSON.stringify(summary)).toContain("Keep the export file");
  });

  it("says a stop before anything was saved as saving none of them", () => {
    expect(importWords({ counts: { ...NONE, rows: 5 }, unsaved: 5, unsavedCodes: 0, records: 5, stopped: true })).toMatchObject({
      kept: "Stopped after saving 0 of 5.",
    });
  });
});

describe("the summary of an import that could not save everything", () => {
  it("names the logins and the codes that were not saved, and says to import again", () => {
    const summary = importWords({ counts: { ...NONE, logins: 3, codes: 1 }, unsaved: 2, unsavedCodes: 1, records: 7 }, undefined, true);
    expect(summary).toMatchObject({
      ok: true,
      leftOut: [
        "2 logins couldn’t be saved: import again to try them",
        "1 authenticator code couldn’t be saved: import again to try it",
        "Keep the export file: it still holds what was left out",
      ],
    });
  });
});
