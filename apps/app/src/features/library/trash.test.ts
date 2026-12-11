import { TRASH_DAYS } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";
import { trashFreesWords } from "./storage/model";
import {
  daysLeft,
  deleteAct,
  deleteHint,
  deleteKind,
  emptyTrashWords,
  leavesWords,
  moreHint,
  pickedByLongPress,
  rootsOf,
  trashedLine,
  trashFailedWords,
  trashPhase,
} from "./trash";
import type { LibraryItem } from "./types";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1, 12, 0, 0);

describe("how long an item in Trash has left", () => {
  it("starts at 30 days, counts down and says today on the last day", () => {
    expect(TRASH_DAYS).toBe(30);
    expect(leavesWords(T0, T0)).toBe("Deleted in 30 days");
    expect(leavesWords(T0, T0 + 10 * DAY)).toBe("Deleted in 20 days");
    expect(leavesWords(T0, T0 + 28 * DAY + 1000)).toBe("Deleted in 2 days");
    expect(leavesWords(T0, T0 + 29 * DAY + 1000)).toBe("Deleted today");
    expect(daysLeft(T0, T0 + 31 * DAY)).toBe(0);
  });
});

describe("the words of a move to Trash", () => {
  it("names one item and counts several", () => {
    expect(trashedLine(["Montreal receipts"])).toBe("“Montreal receipts” moved to Trash");
    expect(trashedLine(["a", "b", "c"])).toBe("3 items moved to Trash");
  });

  it("has an empty state that says items are deleted for good after 30 days", () => {
    expect(emptyTrashWords()).toEqual({ title: "Nothing in Trash", line: "Items in Trash are deleted for good after 30 days." });
  });
});

describe("what a delete says it does", () => {
  const documents = new Set(["doc1", "doc2"]);
  const isDocument = (id: string) => documents.has(id);

  it("says Delete forever for a document your Sylo wrote, which has no Trash, and Move to Trash for what has one", () => {
    expect(deleteKind(["doc1"], isDocument)).toBe("forever");
    expect(deleteKind(["doc1", "doc2"], isDocument)).toBe("forever");
    expect(deleteKind(["file1", "folder1"], isDocument)).toBe("trash");
    expect(deleteAct("forever")).toEqual({ label: "Delete forever", ios: "trash", web: "delete_forever" });
    expect(deleteAct("trash")).toEqual({ label: "Move to Trash", ios: "trash", web: "delete" });
  });

  it("says Delete for a mix: the files go to Trash and the documents are asked about apart", () => {
    expect(deleteKind(["file1", "doc1"], isDocument)).toBe("both");
    expect(deleteAct("both").label).toBe("Delete");
  });

  it("says Move to Trash for an empty selection, where the bar is disabled", () => {
    expect(deleteKind([], isDocument)).toBe("trash");
  });

  it("names the delete in the More actions hint over one item", () => {
    expect(moreHint(deleteKind(["doc1"], isDocument))).toBe("Open, move, rename, details, Delete forever");
    expect(moreHint(deleteKind(["file1"], isDocument))).toBe("Open, move, rename, details, Move to Trash");
  });

  it("tells a screen reader the same", () => {
    expect(deleteHint("forever", 1, "Trip plan")).toBe("Deletes Trip plan forever (Delete key)");
    expect(deleteHint("forever", 2, "Trip plan")).toBe("Deletes 2 documents forever (Delete key)");
    expect(deleteHint("trash", 1, "Receipt.pdf")).toBe("Moves Receipt.pdf to Trash (Delete key)");
    expect(deleteHint("trash", 3, "Receipt.pdf")).toBe("Moves 3 items to Trash (Delete key)");
    expect(deleteHint("both", 2, "Receipt.pdf")).toBe("Files go to Trash; documents are deleted forever (Delete key)");
  });
});

describe("the roots of Trash", () => {
  it("lists files and folders together, newest trashed first", () => {
    const file = (id: string, at: number) => ({ id, title: id, trashedAt: at }) as unknown as LibraryItem;
    const roots = rootsOf([file("a", 5), file("b", 9)], [{ id: "d", name: "Trips", count: 2, trashed: 7 }]);
    expect(roots.map((r) => r.id)).toEqual(["b", "d", "a"]);
  });
});

describe("the full Drive's Trash line", () => {
  it("says what emptying Trash frees, and nothing when Trash holds nothing", () => {
    expect(trashFreesWords({ trash: 1_500_000 })).toMatch(/^Emptying Trash frees 1\.5\s?MB\.$/);
    expect(trashFreesWords({})).toBeUndefined();
    expect(trashFreesWords(undefined)).toBeUndefined();
  });
});

describe("what the Trash screen shows before it has a list", () => {
  it("shows bones until the first read answers, the error when it got no answer, then the list", () => {
    expect(trashPhase({ read: false, failed: false })).toBe("loading");
    expect(trashPhase({ read: false, failed: true })).toBe("failed");
    expect(trashPhase({ read: true, failed: false })).toBe("ready");
    expect(trashPhase({ read: true, failed: true })).toBe("ready");
    expect(trashFailedWords().retry).toBe("Try again");
  });

  it("picks the pressed row on a long press, and keeps the ones already picked", () => {
    expect(pickedByLongPress([], "a")).toEqual(["a"]);
    expect(pickedByLongPress(["a"], "b")).toEqual(["a", "b"]);
    expect(pickedByLongPress(["a", "b"], "a")).toEqual(["a", "b"]);
  });
});
