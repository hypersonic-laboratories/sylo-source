// The preview's neighbours, its swipe and its facts: a file shows "3 of 12 in Receipts", a swipe steps to the file beside it, Details adds who has access.
import { describe, expect, it } from "vitest";

import { buildTree } from "./drive-tree";
import {
  AUDIO_PREVIEW_MAX_BYTES,
  chromeParts,
  drawsAudio,
  frameOf,
  isSong,
  moreActions,
  placeWords,
  previewRows,
  siblings,
  stageGestures,
  swipeStep,
} from "./preview";
import type { LibraryItem } from "./types";

const NOW = Date.UTC(2026, 10, 11, 15, 0, 0);
const tree = buildTree([{ id: "rc", name: "Receipts" }]);

const file = (id: string, inFolder?: string, app?: string) =>
  ({
    id,
    kind: "document",
    title: `${id}.pdf`,
    by: "you",
    addedAt: NOW,
    inFolder,
    source: { kind: "stored", at: 0, line: "Added from a device" },
    remote: app ? { kind: "file", id, app } : { kind: "file", id },
    file: { name: `${id}.pdf`, mime: "application/pdf", path: "Files", bytes: 1000 },
    document: { format: "PDF", label: "PDF", pages: 0, excerpt: "", body: "" },
  }) as unknown as LibraryItem;

const items = [file("a", "rc"), file("b", "rc"), file("c", "rc"), file("top"), file("x", "rc", "notes")];

describe("the files beside a file", () => {
  it("counts only its own folder and names the files either side", () => {
    expect(siblings(items, items[1] as LibraryItem)).toEqual({ at: 2, count: 3, prev: "a", next: "c", folder: "rc" });
  });
  it("has no previous at the first and no next at the last", () => {
    expect(siblings(items, items[0] as LibraryItem)).toMatchObject({ at: 1, prev: undefined, next: "b" });
    expect(siblings(items, items[2] as LibraryItem)).toMatchObject({ at: 3, prev: "b", next: undefined });
  });
  it("keeps an app's own folder apart from the Drive", () => {
    expect(siblings(items, items[4] as LibraryItem)).toMatchObject({ count: 1 });
    expect(siblings(items, items[3] as LibraryItem)).toMatchObject({ count: 1, folder: null });
  });
  it("says where it is", () => {
    expect(placeWords(siblings(items, items[1] as LibraryItem), tree)).toBe("2 of 3 in Receipts");
    expect(placeWords(siblings(items, items[3] as LibraryItem), tree)).toBe("1 of 1 in Drive");
  });
});

describe("a swipe", () => {
  it("steps forward on a drag to the left and back on a drag to the right", () => {
    expect(swipeStep(-120, 10)).toBe(1);
    expect(swipeStep(120, -10)).toBe(-1);
  });
  it("steps on a quick flick that is short", () => {
    expect(swipeStep(-30, 0, -900)).toBe(1);
  });
  it("does nothing while a picture is zoomed in, so the drag moves the picture", () => {
    expect(swipeStep(-200, 0, -900, true)).toBe(0);
  });
  it("does nothing for a short drag or a mostly vertical one", () => {
    expect(swipeStep(-30, 0, 0)).toBe(0);
    expect(swipeStep(-100, 90)).toBe(0);
  });
});

describe("the details", () => {
  it("end with who has access", () => {
    const rows = previewRows(items[0] as LibraryItem, tree, NOW);
    expect(rows[rows.length - 1]).toEqual({ label: "Who has access", value: "Only you, and your Sylo" });
    expect(rows.map((r) => r.label)).toContain("Where");
  });
});

describe("the More menu", () => {
  it("holds Move to Trash for a file in the Drive", () => {
    expect(moreActions(file("a"))).toEqual(["details", "trash"]);
  });

  it("holds Add to Music for a song of the Drive while Music is added, and for nothing else", () => {
    const song = { ...file("a"), file: { name: "a.mp3", mime: "audio/mpeg", path: "Files", bytes: 1000 } };
    expect(isSong(song)).toBe(true);
    expect(isSong(file("a"))).toBe(false);
    expect(isSong({ ...song, trashedAt: NOW })).toBe(false);
    expect(moreActions(song, true, true)).toEqual(["details", "music", "trash"]);
    expect(moreActions(song)).toEqual(["details", "trash"]);
    expect(moreActions(song, false, true)).toEqual(["details"]);
  });

  it("holds Restore and Delete forever in Trash, and nothing to trash for what an app keeps or your Sylo wrote", () => {
    expect(moreActions({ ...file("a"), trashedAt: NOW })).toEqual(["details", "restore", "forever"]);
    expect(moreActions(file("a", undefined, "notes"))).toEqual(["details"]);
    expect(moreActions({ remote: { kind: "document", id: "x" } })).toEqual(["details"]);
    // where documents go to Trash (doc_trash), one your Sylo wrote moves there like a file
    expect(moreActions({ remote: { kind: "document", id: "x" } }, true, false, true)).toEqual(["details", "trash"]);
  });

  it("holds only Details where the session can't write (a browser's companion), in the Drive and in Trash", () => {
    expect(moreActions(file("a"), false)).toEqual(["details"]);
    expect(moreActions({ ...file("a"), trashedAt: NOW }, false)).toEqual(["details"]);
  });
});

describe("the tap that hides the bars", () => {
  it("hides the tools after a tap and brings them back when a sheet or Details opens, and never hides Close", () => {
    for (const hidden of [false, true]) for (const sheet of [false, true]) expect(chromeParts(hidden, sheet).close).toBe(true);
    expect(chromeParts(false, false).rest).toBe(true);
    expect(chromeParts(true, false).rest).toBe(false);
    expect(chromeParts(true, true).rest).toBe(true);
  });
});

describe("the frame", () => {
  const doc = (mime: string, name = "f") => ({ kind: "document", id: name, title: name, file: { mime } }) as unknown as LibraryItem;
  it("is the stage for a picture and a video, a card for paper", () => {
    expect(frameOf({ kind: "photo" } as unknown as LibraryItem)).toBe("stage");
    for (const m of ["video/mp4", "video/quicktime", "image/jpeg"]) expect(frameOf(doc(m))).toBe("stage");
    for (const m of ["application/pdf", "text/markdown", "text/plain"]) expect(frameOf(doc(m))).toBe("card");
    expect(frameOf({ kind: "link" } as unknown as LibraryItem)).toBe("card");
  });
  it("leaves a video's touches to the player", () => {
    expect(stageGestures("stage", "video/mp4").yieldToPlayer).toBe(true);
    expect(stageGestures("stage", "image/jpeg").yieldToPlayer).toBe(false);
    expect(stageGestures("card", "application/pdf").yieldToPlayer).toBe(false);
  });
});

describe("what is drawn as audio", () => {
  it("draws an audio file at reading size within the held limit, and nothing else", () => {
    expect(drawsAudio("audio/mpeg", 4_000_000, false)).toBe(true);
    expect(drawsAudio("audio/x-m4a", 100, false)).toBe(true);
    expect(drawsAudio("audio/mpeg", AUDIO_PREVIEW_MAX_BYTES + 1, false)).toBe(false);
    expect(drawsAudio("audio/mpeg", 100, true)).toBe(false);
    expect(drawsAudio("video/mp4", 100, false)).toBe(false);
  });
});
