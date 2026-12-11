// The person's folders as a tree: what is in a folder, the path to one, what a move may do, and the names a clash is given.
import { describe, expect, it } from "vitest";

import {
  alreadyIn,
  buildTree,
  canMoveInto,
  type DriveFolder,
  deepCount,
  depthOf,
  folderOfItem,
  isFolderId,
  itemsIn,
  MAX_DEPTH,
  uniqueName,
} from "./drive-tree";
import type { LibraryItem } from "./types";

const folder = (id: string, name: string, parent?: string): DriveFolder => ({ id, name, ...(parent === undefined ? {} : { parent }) });
const file = (id: string, bytes: number, inFolder?: string) =>
  ({
    id,
    kind: "document",
    title: id,
    by: "you",
    addedAt: 0,
    source: { kind: "stored", at: 0, line: "" },
    file: { name: id, mime: "text/plain", path: "Files", bytes },
    document: { format: "File", pages: 0, excerpt: "", body: "" },
    ...(inFolder === undefined ? {} : { inFolder }),
  }) as LibraryItem;

const folders = [
  folder("trips", "Trips"),
  folder("mtl", "Montreal 2026", "trips"),
  folder("lis", "Lisbon", "trips"),
  folder("home", "Home"),
  folder("bills", "Bills", "home"),
];
const tree = buildTree(folders);

describe("the folder tree", () => {
  it("lists the folders in a folder by name, numbers by value", () => {
    expect(tree.kids(null).map((f) => f.name)).toEqual(["Home", "Trips"]);
    expect(tree.kids("trips").map((f) => f.name)).toEqual(["Lisbon", "Montreal 2026"]);
    const numbered = buildTree([folder("a", "Trip 10"), folder("b", "Trip 2")]);
    expect(numbered.kids(null).map((f) => f.name)).toEqual(["Trip 2", "Trip 10"]);
  });

  it("gives the path from the top down, and what is inside what", () => {
    expect(tree.path("bills").map((f) => f.name)).toEqual(["Home", "Bills"]);
    expect(tree.path(null)).toEqual([]);
    expect(tree.inside("bills", "home")).toBe(true);
    expect(tree.inside("home", "bills")).toBe(false);
    expect(tree.inside("home", "home")).toBe(true);
    expect(tree.below("trips").sort()).toEqual(["lis", "mtl"]);
    expect(depthOf(tree, "bills")).toBe(2);
    expect(depthOf(tree, null)).toBe(0);
  });

  it("shows a folder whose parent is not known at the top, and survives a loop", () => {
    const odd = buildTree([folder("x", "X", "unknown")]);
    expect(odd.kids(null).map((f) => f.id)).toEqual(["x"]);
    const loop = buildTree([folder("a", "A", "b"), folder("b", "B", "a")]);
    expect(loop.path("a").length).toBeLessThanOrEqual(MAX_DEPTH + 2);
    expect(loop.kids(null)).toEqual([]);
  });

  it("counts what is under a folder, all levels", () => {
    const items = [file("one", 10, "mtl"), file("two", 5, "trips"), file("three", 1, "bills"), file("top", 100)];
    expect(deepCount(tree, items, "trips")).toEqual({ folders: 2, files: 2, bytes: 15 });
    expect(deepCount(tree, items, "home")).toEqual({ folders: 1, files: 1, bytes: 1 });
    expect(itemsIn(items, "trips").map((i) => i.id)).toEqual(["two"]);
    expect(itemsIn(items, null).map((i) => i.id)).toEqual(["top"]);
    expect(folderOfItem(items[3])).toBeNull();
  });

  it("refuses a folder into itself or under itself, and nothing else", () => {
    expect(canMoveInto(tree, ["trips"], "mtl")).toBe(false);
    expect(canMoveInto(tree, ["trips"], "trips")).toBe(false);
    expect(canMoveInto(tree, ["trips", "home"], "bills")).toBe(false);
    expect(canMoveInto(tree, ["mtl"], "home")).toBe(true);
    expect(canMoveInto(tree, ["trips"], null)).toBe(true);
    expect(canMoveInto(tree, ["file-1"], "bills")).toBe(true);
  });

  it("knows when everything named is already where it would go", () => {
    const items = [file("a", 1, "mtl"), file("b", 1)];
    expect(alreadyIn(tree, items, ["a"], "mtl")).toBe(true);
    expect(alreadyIn(tree, items, ["a", "b"], "mtl")).toBe(false);
    expect(alreadyIn(tree, items, ["mtl"], "trips")).toBe(true);
    expect(alreadyIn(tree, items, ["trips"], null)).toBe(true);
    expect(alreadyIn(tree, items, [], null)).toBe(false);
  });

  it("reads a folder id as the server writes it", () => {
    expect(isFolderId(`d${"A".repeat(21)}`)).toBe(true);
    expect(isFolderId(`f${"A".repeat(21)}`)).toBe(false);
    expect(isFolderId("d-trips")).toBe(false);
  });
});

describe("a name that clashes", () => {
  it("gets (2), (3) before the extension of a file and at the end of a folder's name", () => {
    expect(uniqueName("Taxes.pdf", [])).toBe("Taxes.pdf");
    expect(uniqueName("Taxes.pdf", ["taxes.PDF"])).toBe("Taxes (2).pdf");
    expect(uniqueName("Taxes.pdf", ["Taxes.pdf", "Taxes (2).pdf"])).toBe("Taxes (3).pdf");
    expect(uniqueName("Taxes.2026", ["Taxes.2026"], "folder")).toBe("Taxes.2026 (2)");
    expect(uniqueName(".env", [".env"])).toBe(".env (2)");
    // composed and decomposed forms are one name
    expect(uniqueName("Café", ["Café"], "folder")).toBe("Café (2)");
  });
});
