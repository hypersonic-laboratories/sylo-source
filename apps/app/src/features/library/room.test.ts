import { MAX_ARTIFACTS, MAX_ARTIFACTS_TOTAL_BYTES, MAX_PICTURE_ARTIFACT_BYTES } from "@sylo/protocol/client/artifacts";
import { describe, expect, it } from "vitest";

import { libraryRoom } from "./room.ts";
import type { LibraryItem } from "./types.ts";

const item = (n: number, bytes: number, remote: LibraryItem["remote"] = { kind: "document", id: `d${n}` }): LibraryItem =>
  ({ kind: "document", id: `i${n}`, remote, file: { bytes } }) as unknown as LibraryItem;
const many = (count: number, bytes: number) => Array.from({ length: count }, (_, n) => item(n, bytes));

describe("the Library's room", () => {
  it("is ok for a Library well under both limits, and near from nine tenths of either", () => {
    expect(libraryRoom(many(10, 1000))).toBe("ok");
    expect(libraryRoom(many(Math.ceil(MAX_ARTIFACTS * 0.9), 10))).toBe("near");
    expect(libraryRoom([item(1, Math.ceil(MAX_ARTIFACTS_TOTAL_BYTES * 0.9))])).toBe("near");
  });

  it("is full at the item limit, and where the next picture would not fit", () => {
    expect(libraryRoom(many(MAX_ARTIFACTS, 10))).toBe("full");
    expect(libraryRoom([item(1, MAX_ARTIFACTS_TOTAL_BYTES - MAX_PICTURE_ARTIFACT_BYTES + 1)])).toBe("full");
    expect(libraryRoom([item(1, MAX_ARTIFACTS_TOTAL_BYTES - MAX_PICTURE_ARTIFACT_BYTES)])).toBe("near");
  });

  it("counts only what the server keeps as documents, not Files or the samples", () => {
    expect(libraryRoom(many(MAX_ARTIFACTS, 10).map((i) => ({ ...i, remote: { kind: "file", id: "f" } }) as LibraryItem))).toBe("ok");
    expect(libraryRoom(many(MAX_ARTIFACTS, 10).map((i) => ({ ...i, remote: undefined }) as LibraryItem))).toBe("ok");
  });

  it("counts a picture at the base64 text the server keeps, a third more than its file", () => {
    const photo = { kind: "photo", id: "p", remote: { kind: "document", id: "p" }, file: { bytes: 300_000 } } as unknown as LibraryItem;
    expect(libraryRoom([{ ...photo, file: { bytes: Math.floor((MAX_ARTIFACTS_TOTAL_BYTES * 3) / 4) - 600_000 } } as LibraryItem])).toBe("near");
  });
});
