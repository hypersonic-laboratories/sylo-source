import { describe, expect, it } from "vitest";

import type { LibraryItem } from "@/features/library/types";

import { asksDrive, driveFolders, grantFolders } from "./drive-pick";

const doc = (folder: string | undefined): LibraryItem => ({ kind: "document", document: { folder } }) as unknown as LibraryItem;

describe("driveFolders", () => {
  it("lists the top-level folders of the Drive's files once each, sorted, and ignores files with none", () => {
    expect(
      driveFolders([doc("Taxes/2025"), doc("Statements"), doc("Taxes"), doc(undefined), doc("/Receipts/x"), { kind: "photo" } as unknown as LibraryItem]),
    ).toEqual(["Receipts", "Statements", "Taxes"]);
  });
});

describe("grantFolders", () => {
  it("limits each Drive capability the app asks for to the picked folders, and only those", () => {
    expect(grantFolders(["files", "drive.read"], false, ["Taxes"])).toEqual([{ capability: "drive.read", folders: ["Taxes"] }]);
    expect(grantFolders(["drive.read", "drive.write"], false, ["A"])).toEqual([
      { capability: "drive.read", folders: ["A"] },
      { capability: "drive.write", folders: ["A"] },
    ]);
  });

  it("sends none for the whole Drive, for no pick or for an app that asks for no Drive", () => {
    expect(grantFolders(["drive.read"], true, ["Taxes"])).toBeUndefined();
    expect(grantFolders(["drive.read"], false, [])).toBeUndefined();
    expect(grantFolders(["files"], false, ["Taxes"])).toBeUndefined();
    expect(asksDrive(["files"])).toBe(false);
    expect(asksDrive(["drive.write"])).toBe(true);
  });
});
