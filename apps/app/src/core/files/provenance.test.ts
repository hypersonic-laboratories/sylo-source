import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";

import type { ApprovalWords } from "../chat/approval.ts";
import type { FilesEvent } from "../chat/store.ts";
import { fileNote, hostOf, KnownFiles, keptDay, notInLibrary, sourcePhrase, withFileNotes } from "./provenance.ts";

const NOW = Date.parse("2026-10-22T12:00:00.000Z");
const HASH = "B".repeat(43);
const file = (over: Partial<FileRef> = {}): FileRef => ({
  id: "f1AAAAAAAAAAAAAAAAAAAA",
  name: "return.pdf",
  media: "application/pdf",
  size: 4096,
  sha256: HASH,
  path: "Taxes/2026",
  source: { kind: "download", origin: "https://www.tax.example.com/forms" },
  at: "2026-10-14T09:30:00.000Z",
  waiting: false,
  words: false,
  ...over,
});
const words = (...rows: ApprovalWords["rows"][number][]): ApprovalWords => ({
  kind: "send",
  ask: "send a message",
  account: "me@example.com",
  rows: [...rows],
});
const attached = (name = "return.pdf", sha256 = HASH, size = 4096) => ({ label: "Attached", value: `${name} (4 KB)`, of: { name, sha256, size } });

describe("what a stored file is called beside its name", () => {
  it("says where a file came from in the words Drive uses", () => {
    expect(sourcePhrase({ kind: "download", origin: "https://www.tax.example.com/x" })).toBe("From a browser task on tax.example.com");
    expect(sourcePhrase({ kind: "download" })).toBe("From a browser task");
    expect(sourcePhrase({ kind: "output" })).toBe("Made by a task");
    expect(sourcePhrase({ kind: "attachment" })).toBe("From you");
    expect(sourcePhrase({ kind: "device" })).toBe("From you");
    // a kind a later minor adds is not claimed to be the person's own
    expect(sourcePhrase({ kind: "from-the-future" } as unknown as FileRef["source"])).toBe("Kept in your Drive");
    expect(hostOf("not a url")).toBeUndefined();
  });

  it("dates a file by its day, with the year only when it is another year's", () => {
    expect(keptDay("2026-10-14T09:30:00.000Z", NOW)).toBe(
      `Kept ${new Date("2026-10-14T09:30:00.000Z").toLocaleDateString(undefined, { month: "short", day: "numeric" })}`,
    );
    expect(keptDay("2025-10-14T09:30:00.000Z", NOW)).toContain("2025");
  });

  it("writes one line: folder, source and day, and the name it is kept by when that is another", () => {
    const line = fileNote(file(), "return.pdf", NOW);
    expect(line.startsWith("Taxes/2026 · From a browser task on tax.example.com · Kept ")).toBe(true);
    const { path: _folder, ...noFolder } = file();
    expect(fileNote({ ...noFolder, source: { kind: "device" } }, "return.pdf", NOW).startsWith("From you · Kept ")).toBe(true);
    expect(fileNote(file({ name: "other.pdf" }), "return.pdf", NOW).startsWith("Kept as other.pdf · Taxes/2026")).toBe(true);
  });

  it("does not call a file that waits for its key kept: it is not saved yet", () => {
    const line = fileNote(file({ waiting: true }), "return.pdf", NOW);
    expect(line).toContain("Not saved yet");
    expect(line).not.toContain("Kept ");
  });
});

describe("the files this device knows", () => {
  it("claims nothing until the whole list is read", () => {
    const known = new KnownFiles();
    known.see({ kind: "file", file: file() } as FilesEvent);
    expect(known.find(HASH, 4096)).toBe("unread");
    known.complete([file()]);
    expect(known.find(HASH, 4096)).toMatchObject({ name: "return.pdf" });
  });

  it("finds a file by hash and size together: the same bytes of another size, or another file of the same size, are not it", () => {
    const known = new KnownFiles();
    known.complete([file()]);
    expect(known.find(HASH, 4097)).toBeUndefined();
    expect(known.find("C".repeat(43), 4096)).toBeUndefined();
  });

  it("takes a file gone out, and takes the newest of several with the same bytes", () => {
    const known = new KnownFiles();
    known.complete([
      file({ id: "f1AAAAAAAAAAAAAAAAAAAA", at: "2026-10-01T00:00:00.000Z" }),
      file({ id: "f2AAAAAAAAAAAAAAAAAAAA", at: "2026-10-10T00:00:00.000Z" }),
    ]);
    expect((known.find(HASH, 4096) as FileRef).id).toBe("f2AAAAAAAAAAAAAAAAAAAA");
    known.see({ kind: "file_gone", id: "f2AAAAAAAAAAAAAAAAAAAA" } as FilesEvent);
    known.see({ kind: "file_gone", id: "f1AAAAAAAAAAAAAAAAAAAA" } as FilesEvent);
    expect(known.find(HASH, 4096)).toBeUndefined();
    known.forget();
    expect(known.find(HASH, 4096)).toBe("unread");
  });
});

describe("a read of the list and the news that comes while it runs", () => {
  const A = "f1AAAAAAAAAAAAAAAAAAAA";
  const B = "f2AAAAAAAAAAAAAAAAAAAA";
  const C = "f3AAAAAAAAAAAAAAAAAAAA";

  it("takes a file kept since the read began, and takes out one gone since, which the read could not tell of", () => {
    const known = new KnownFiles();
    const token = known.begin();
    // a size each, so a lookup tells them apart
    known.see({ kind: "file", file: file({ id: C, size: 3 }) } as FilesEvent);
    known.see({ kind: "file_gone", id: B } as FilesEvent);
    expect(known.complete([file({ id: A, size: 1 }), file({ id: B, size: 2 })], token)).toBe(true);
    expect(known.find(HASH, 1)).toBeDefined();
    expect(known.find(HASH, 2)).toBeUndefined();
    expect(known.find(HASH, 3)).toBeDefined();
  });

  it("drops a read that was begun before the connection was lost: its list is not whole any more", () => {
    const known = new KnownFiles();
    const token = known.begin();
    known.forget();
    expect(known.complete([file()], token)).toBe(false);
    expect(known.read).toBe(false);
    expect(known.find(HASH, 4096)).toBe("unread");
    // the read begun after it is taken
    expect(known.complete([file()], known.begin())).toBe(true);
    expect(known.find(HASH, 4096)).toMatchObject({ name: "return.pdf" });
  });
});

describe("an approval card's attached files", () => {
  it("shows what a file is where it is found, and warns where it is not", () => {
    const known = new KnownFiles();
    known.complete([file()]);
    const said = withFileNotes(words({ label: "To", value: "ana@example.com" }, attached(), attached("tax.pdf", "C".repeat(43), 10)), known, NOW);
    expect(said.rows[0]).toEqual({ label: "To", value: "ana@example.com" });
    expect(said.rows[1]?.note).toContain("From a browser task on tax.example.com");
    expect(said.rows[2]?.note).toBe(notInLibrary());
  });

  it("keeps what is wrong with a name beside the Library's word, and says it before the list is read", () => {
    const problem = "This isn’t a name a file can have.";
    const row = { ...attached(), problem };
    const unread = withFileNotes(words(row), new KnownFiles(), NOW);
    expect(unread.rows[0]?.note).toBe(problem);
    const known = new KnownFiles();
    known.complete([]);
    expect(withFileNotes(words(row), known, NOW).rows[0]?.note).toBe(`${problem} ${notInLibrary()}`);
  });

  it("is the very words it was given while the list is unread, and for a card with no attachment", () => {
    const plain = words({ label: "To", value: "ana@example.com" });
    expect(withFileNotes(plain, new KnownFiles(), NOW)).toBe(plain);
    const withFile = words(attached());
    expect(withFileNotes(withFile, new KnownFiles(), NOW).rows[0]?.note).toBeUndefined();
  });
});
