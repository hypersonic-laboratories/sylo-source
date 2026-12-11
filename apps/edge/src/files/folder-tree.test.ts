// The person's Drive tree (change `drive_folders`): what a folder or a file may be called, where it may go and how much a folder may hold.
import { MAX_FOLDER_DEPTH, MAX_FOLDER_ITEMS } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";
import { FolderTree, foldName, type TreeFile, type TreeFolder } from "./folder-tree.ts";

const folder = (id: string, name: string, parent?: string): TreeFolder => ({ id, name, parent });
const file = (id: string, name: string, at?: string): TreeFile => ({ id, name, folder: at });

describe("tree.no-cycle", () => {
  const tree = new FolderTree([folder("dA", "A"), folder("dB", "B", "dA"), folder("dC", "C", "dB")], []);

  it("refuses a folder moved into itself, its child or its grandchild, and allows a move up", () => {
    expect(tree.planMove(["dA"], "dA")).toEqual({ ok: false, code: "invalid" });
    expect(tree.planMove(["dA"], "dB")).toEqual({ ok: false, code: "invalid" });
    expect(tree.planMove(["dA"], "dC")).toEqual({ ok: false, code: "invalid" });
    expect(tree.planMove(["dC"], undefined)).toMatchObject({ ok: true });
    expect(tree.planMove(["dC"], "dA")).toMatchObject({ ok: true });
  });

  it("refuses the whole move when one item is bad, and an item that is not there", () => {
    expect(tree.planMove(["dC", "dA"], "dB")).toEqual({ ok: false, code: "invalid" });
    expect(tree.planMove(["dZ"], undefined)).toEqual({ ok: false, code: "not_found" });
    expect(tree.planMove(["dC"], "dZ")).toEqual({ ok: false, code: "not_found" });
  });
});

describe("tree.limits", () => {
  it("refuses a folder past 64 levels and a move that would take a subtree past them", () => {
    const chain: TreeFolder[] = [];
    for (let level = 1; level <= MAX_FOLDER_DEPTH; level++) {
      chain.push(folder(`d${level}`, `L${level}`, level === 1 ? undefined : `d${level - 1}`));
    }
    const deep = new FolderTree([...chain, folder("dX", "X"), folder("dY", "Y", "dX")], []);
    expect(deep.depth(`d${MAX_FOLDER_DEPTH}`)).toBe(MAX_FOLDER_DEPTH);
    expect(deep.planMake(`d${MAX_FOLDER_DEPTH}`, "one more")).toEqual({ ok: false, code: "limit_reached" });
    expect(deep.planMake(`d${MAX_FOLDER_DEPTH - 1}`, "last")).toMatchObject({ ok: true });
    expect(deep.planMove(["dX"], `d${MAX_FOLDER_DEPTH - 1}`)).toEqual({ ok: false, code: "limit_reached" });
    expect(deep.planMove(["dY"], `d${MAX_FOLDER_DEPTH - 1}`)).toMatchObject({ ok: true });
  });

  it("refuses the 10,001st item in a folder, for a put, a make and a move", () => {
    const files = Array.from({ length: MAX_FOLDER_ITEMS }, (_, index) => file(`f${index}`, `n${index}.txt`, "dFull"));
    const tree = new FolderTree([folder("dFull", "Full"), folder("dOther", "Other")], [...files, file("fMore", "more.txt", "dOther")]);
    expect(tree.count("dFull")).toBe(MAX_FOLDER_ITEMS);
    expect(tree.planPut("dFull", "x.txt")).toEqual({ ok: false, code: "limit_reached" });
    expect(tree.planMake("dFull", "inside")).toEqual({ ok: false, code: "limit_reached" });
    expect(tree.planMove(["fMore"], "dFull")).toEqual({ ok: false, code: "limit_reached" });
    expect(tree.planPut("dOther", "x.txt")).toMatchObject({ ok: true });
  });

  it("gives a case-only or NFC-only clash a number before the extension", () => {
    const tree = new FolderTree([folder("dA", "Taxes")], [file("f1", "Return.pdf"), file("f2", "café.txt")]);
    expect(tree.planPut(undefined, "return.PDF")).toEqual({ ok: true, name: "return (2).PDF" });
    expect(tree.planPut(undefined, "café.txt")).toEqual({ ok: true, name: "café (2).txt" });
    expect(tree.planMake(undefined, "TAXES")).toMatchObject({ ok: true, existing: "dA", name: "Taxes" });
    expect(tree.planMake(undefined, "Return.pdf")).toEqual({ ok: true, name: "Return.pdf (2)" });
    const twice = new FolderTree([], [file("f1", "a.txt"), file("f2", "a (2).txt")]);
    expect(twice.planPut(undefined, "a.txt")).toEqual({ ok: true, name: "a (3).txt" });
  });

  it("renames to its own name without a clash, and to a taken name with one", () => {
    const tree = new FolderTree([folder("dA", "A"), folder("dB", "B")], [file("f1", "x.txt")]);
    expect(tree.planRename("dA", "a")).toEqual({ ok: true, name: "a" });
    expect(tree.planRename("dA", "B")).toEqual({ ok: true, name: "B (2)" });
    expect(tree.planRename("dZ", "q")).toEqual({ ok: false, code: "not_found" });
  });

  it("names a clash among the items of one move", () => {
    const tree = new FolderTree([folder("dA", "A"), folder("dB", "B")], [file("f1", "x.txt", "dA"), file("f2", "x.txt", "dB"), file("f3", "x.txt")]);
    const plan = tree.planMove(["f1", "f2"], undefined);
    expect(plan).toMatchObject({ ok: true });
    expect(plan.ok && plan.moves.map((move) => move.name)).toEqual(["x (2).txt", "x (3).txt"]);
  });
});

describe("paths", () => {
  const tree = new FolderTree([folder("dA", "Taxes"), folder("dB", "2025", "dA"), folder("dC", "Receipts", "dB")], []);
  it("spells a folder and resolves a path without regard to case", () => {
    expect(tree.pathOf("dC")).toBe("Taxes/2025/Receipts");
    expect(tree.pathOf(undefined)).toBe("");
    expect(tree.resolve("taxes/2025/RECEIPTS")).toBe("dC");
    expect(tree.resolve("")).toBe("");
    expect(tree.resolve("Taxes/2026")).toBeUndefined();
    expect(foldName("Café")).toBe(foldName("Café"));
  });

  it("shows a folder whose parent is gone at the top", () => {
    const orphaned = new FolderTree([folder("dB", "B", "dGone")], []);
    expect(orphaned.parentOf("dB")).toBeUndefined();
    expect(orphaned.orphans).toEqual(["dB"]);
    expect(orphaned.pathOf("dB")).toBe("B");
  });

  it("lists a subtree bottom up", () => {
    const sub = tree.subtree("dA");
    expect(sub.folders).toEqual(["dC", "dB", "dA"]);
  });
});
