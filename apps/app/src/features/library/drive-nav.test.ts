// Where the person is in their Drive and what a move or a delete does to it: the listing (a folder's own, or flat while a filter or search is on), the way
// back and the path, the selection and the URL's folder and selection, the Move picker and the ask before a folder is deleted.
import { describe, expect, it } from "vitest";

import { keyIsAControls } from "@/ui/keyOwner";
import {
  backLabel,
  crumbs,
  deepOf,
  deleteAsk,
  devSheet,
  domId,
  faceItems,
  fitCrumbs,
  flatMode,
  folderWords,
  gridStep,
  idsOf,
  isTile,
  listing,
  movable,
  moveHere,
  parentOf,
  pathWords,
  pickerOpens,
  pickerRows,
  pickerStart,
  stepPlan,
  toggled,
  whereNow,
  whereWords,
} from "./drive-nav";
import { buildTree, type DriveFolder } from "./drive-tree";
import type { LibraryItem } from "./types";

const folder = (id: string, name: string, parent?: string): DriveFolder => ({ id, name, ...(parent === undefined ? {} : { parent }) });
const file = (id: string, bytes: number, inFolder?: string, addedAt = 0) =>
  ({
    id,
    kind: "document",
    title: id,
    by: "you",
    addedAt,
    source: { kind: "stored", at: 0, line: "" },
    remote: { kind: "file", id },
    file: { name: id, mime: "text/plain", path: "Files", bytes },
    document: { format: "File", pages: 0, excerpt: "", body: "" },
    ...(inFolder === undefined ? {} : { inFolder }),
  }) as LibraryItem;

const tree = buildTree([
  folder("trips", "Trips"),
  folder("mtl", "Montreal", "trips"),
  folder("lis", "Lisbon", "trips"),
  folder("home", "Home"),
  folder("bills", "Bills", "home"),
]);
const items = [
  file("a", 2_000_000, "mtl", 5),
  file("b", 1_000_000, "mtl", 9),
  file("c", 500_000, "bills", 7),
  file("d", 100, undefined, 1),
  file("e", 100, "trips", 3),
  file("f", 100, "lis", 8),
];

describe("what the Drive draws", () => {
  it("lists a folder's own folders and files, and the top's unfiled things", () => {
    const top = listing(tree, items, null, "all", "");
    expect(top.flat).toBe(false);
    expect(top.folders.map((f) => f.name)).toEqual(["Home", "Trips"]);
    expect(top.items.map((i) => i.id)).toEqual(["d"]);
    const trips = listing(tree, items, "trips", "all", "");
    expect(trips.folders.map((f) => f.name)).toEqual(["Lisbon", "Montreal"]);
    expect(trips.items.map((i) => i.id)).toEqual(["e"]);
  });

  it("goes flat across every folder while a filter or a search is on", () => {
    expect(flatMode("all", "")).toBe(false);
    expect(flatMode("all", "  ")).toBe(false);
    expect(flatMode("photos", "")).toBe(true);
    expect(flatMode("all", "porter")).toBe(true);
    const flat = listing(tree, items, "trips", "files", "");
    expect(flat.flat).toBe(true);
    expect(flat.folders).toEqual([]);
    expect(flat.items.map((i) => i.id).sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("draws a folder's face from the newest four things anywhere inside it", () => {
    expect(faceItems(tree, items, "trips").map((i) => i.id)).toEqual(["b", "f", "a", "e"]);
    expect(faceItems(tree, items, "trips", 2).map((i) => i.id)).toEqual(["b", "f"]);
    expect(faceItems(tree, items, "bills").map((i) => i.id)).toEqual(["c"]);
    expect(faceItems(tree, [], "trips")).toEqual([]);
  });

  it("says what is directly in a folder", () => {
    expect(folderWords(tree, items, "trips")).toBe("2 folders, 1 item");
    expect(folderWords(tree, items, "mtl")).toBe("2 items");
    expect(folderWords(tree, items, "home")).toBe("1 folder");
    expect(folderWords(tree, items, "lis")).toBe("1 item");
    expect(folderWords(tree, [], "lis")).toBe("Empty");
  });
});

describe("where you are", () => {
  it("names the folder above for back, and Drive at the top level", () => {
    expect(backLabel(tree, "mtl")).toBe("Trips");
    expect(backLabel(tree, "trips")).toBe("Drive");
    expect(backLabel(tree, null)).toBe("Drive");
    expect(parentOf(tree, "mtl")).toBe("trips");
    expect(parentOf(tree, "trips")).toBeNull();
  });

  it("gives the path under the title, each step something to go to", () => {
    expect(crumbs(tree, "mtl")).toEqual([
      { id: null, label: "Drive" },
      { id: "trips", label: "Trips" },
      { id: "mtl", label: "Montreal" },
    ]);
    expect(crumbs(tree, null)).toEqual([{ id: null, label: "Drive" }]);
    expect(pathWords(tree, "bills")).toBe("Drive › Home › Bills");
  });
});

describe("the selection and the address", () => {
  it("adds and takes away", () => {
    expect(toggled([], "a")).toEqual(["a"]);
    expect(toggled(["a", "b"], "a")).toEqual(["b"]);
  });

  it("round-trips through the URL's select param", () => {
    const ids = ["a", "dBBBBBBBBBBBBBBBBBBBBB"];
    expect(idsOf(ids.join(","))).toEqual(ids);
    expect(idsOf(undefined)).toEqual([]);
    expect(idsOf("a,,b,")).toEqual(["a", "b"]);
  });

  it("opens the sheet a dev address names, on the first selected thing", () => {
    expect(devSheet({ sheet: "move", select: "a,b" })).toEqual({ kind: "move", ids: ["a", "b"] });
    expect(devSheet({ sheet: "details", select: "a,b" })).toEqual({ kind: "details", id: "a" });
    expect(devSheet({ sheet: "rename", select: "a" })).toEqual({ kind: "rename", id: "a" });
    expect(devSheet({ sheet: "new" })).toEqual({ kind: "new" });
    expect(devSheet({ sheet: "add" })).toEqual({ kind: "add" });
    expect(devSheet({ sheet: "move" })).toBeNull();
    expect(devSheet({})).toBeNull();
  });

  it("keeps the grid's column when an arrow crosses from the folders to the files", () => {
    // 5 folders then 4 files, 3 columns: folders 0-2 / 3-4, files 5-7 / 8
    expect(gridStep(5, 9, 3, 1, 1)).toBe(4);
    expect(gridStep(5, 9, 3, 4, 1)).toBe(6);
    expect(gridStep(5, 9, 3, 0, 1)).toBe(3);
    expect(gridStep(5, 9, 3, 5, -1)).toBe(3);
    expect(gridStep(5, 9, 3, 7, -1)).toBe(4);
    expect(gridStep(5, 9, 3, 6, 1)).toBe(8);
    expect(gridStep(5, 9, 3, 8, 1)).toBe(8);
    expect(gridStep(0, 4, 3, 0, -1)).toBe(0);
  });
});

describe("the Move picker", () => {
  it("opens on the folder the things are in, every time", () => {
    expect(whereNow(tree, items, ["a", "b"])).toBe("mtl");
    expect(pickerStart(tree, "mtl")).toBe("mtl");
    expect(pickerStart(tree, "trips")).toBe("trips");
    expect(pickerStart(tree, null)).toBeNull();
    // a folder that is gone opens at the top
    expect(pickerStart(tree, "nowhere")).toBeNull();
    // things from different places have no one place: the picker opens at the top
    expect(whereNow(tree, items, ["a", "c"])).toBeNull();
    expect(whereNow(tree, items, ["lis"])).toBe("trips");
  });

  it("marks where the things are now and refuses a folder as its own target", () => {
    const rows = pickerRows(tree, items, ["mtl"], "trips", "trips");
    const by = Object.fromEntries(rows.map((r) => [r.folder.id, r]));
    expect(by.mtl.blocked).toBe(true);
    expect(by.lis.blocked).toBe(false);
    const files = pickerRows(tree, items, ["a"], "trips", "mtl");
    expect(files.find((r) => r.folder.id === "mtl")?.here).toBe(true);
    // a folder with folders in it can be gone into
    expect(pickerRows(tree, items, ["a"], null, "mtl").find((r) => r.folder.id === "trips")?.deeper).toBe(true);
    expect(pickerRows(tree, items, ["a"], null, "mtl").find((r) => r.folder.id === "trips")?.files).toBe(4);
  });

  it("says what is in a picker row as the Drive row does: folders and files both count", () => {
    const rows = pickerRows(tree, items, ["a"], null, "mtl");
    const trips = rows.find((r) => r.folder.id === "trips");
    expect(trips?.words).toBe("2 folders, 1 item");
    expect(pickerRows(tree, items, ["a"], "trips", null).find((r) => r.folder.id === "lis")?.words).toBe(folderWords(tree, items, "lis"));
  });

  it("enters any folder that can take the things, a leaf too, so Move here names the folder shown", () => {
    const rows = pickerRows(tree, items, ["mtl"], "trips", "trips");
    const by = Object.fromEntries(rows.map((r) => [r.folder.id, r]));
    expect(by.lis.deeper).toBe(false);
    expect(pickerOpens(by.lis)).toBe(true);
    expect(pickerOpens(by.mtl)).toBe(false);
    expect(moveHere(tree, items, ["a"], "lis")).toEqual({ label: "Move here", ok: true });
  });

  it("says Already here, and Can’t move here, instead of moving", () => {
    expect(moveHere(tree, items, ["a", "b"], "mtl")).toEqual({ label: "Already here", ok: false });
    expect(moveHere(tree, items, ["a"], "lis")).toEqual({ label: "Move here", ok: true });
    expect(moveHere(tree, items, ["a"], null)).toEqual({ label: "Move here", ok: true });
    expect(moveHere(tree, items, ["trips"], "mtl")).toEqual({ label: "Can’t move here", ok: false });
    expect(moveHere(tree, items, ["trips"], "trips")).toEqual({ label: "Can’t move here", ok: false });
    expect(moveHere(tree, items, ["d"], null)).toEqual({ label: "Already here", ok: false });
  });

  it("moves only what your Sylo keeps (the samples all move)", () => {
    const doc = { ...file("w", 1), remote: { kind: "document", id: "w" } } as LibraryItem;
    expect(movable(file("a", 1), false)).toBe(true);
    expect(movable(doc, false)).toBe(false);
    expect(movable(doc, true)).toBe(true);
  });
});

describe("deleting folders", () => {
  it("asks nothing for files alone", () => {
    expect(deleteAsk(tree, items, ["a", "b"])).toBeNull();
  });

  it("says what goes with a folder, all levels", () => {
    expect(deepOf(tree, items, ["trips"])).toEqual({ folders: 2, files: 4, bytes: 3_000_200 });
    const ask = deleteAsk(tree, items, ["trips"]);
    expect(ask?.title).toBe("Delete Trips?");
    expect(ask?.body).toBe("It has 2 folders and 4 files (3 MB). You can undo this for a few seconds.");
    expect(ask?.confirm).toBe("Delete");
    expect(deleteAsk(tree, items, ["lis"])?.body).toBe("It has 1 file (1 KB). You can undo this for a few seconds.");
    expect(deleteAsk(tree, [], ["lis"])?.body).toBe("It’s empty.");
  });

  it("counts a selection of several once, a file inside a selected folder with it", () => {
    expect(deepOf(tree, items, ["trips", "mtl", "a"])).toEqual({ folders: 1, files: 4, bytes: 3_000_200 });
    const ask = deleteAsk(tree, items, ["home", "d"]);
    expect(ask?.title).toBe("Delete 2 items?");
    expect(ask?.body).toContain("1 folder and 2 files");
  });
});

describe("Back steps up one folder (each step down is its own screen on the stack)", () => {
  it("steps down by a push, so the system Back has a parent to return to", () => {
    expect(stepPlan(tree, [null], null, "trips")).toEqual({ how: "push" });
    expect(stepPlan(tree, [null, "trips"], "trips", "mtl")).toEqual({ how: "push" });
  });
  it("steps up by popping the screens above, one level or several", () => {
    expect(stepPlan(tree, [null, "trips", "mtl"], "mtl", "trips")).toEqual({ how: "pop", count: 1 });
    expect(stepPlan(tree, [null, "trips", "mtl"], "mtl", null)).toEqual({ how: "pop", count: 2 });
  });
  it("replaces the screen when the folder above is not on the stack (a deep link), so Back does not walk down again", () => {
    expect(stepPlan(tree, ["mtl"], "mtl", "trips")).toEqual({ how: "replace" });
    expect(stepPlan(tree, ["mtl"], "mtl", null)).toEqual({ how: "replace" });
  });
  it("goes sideways (a folder that is not above) by a push", () => {
    expect(stepPlan(tree, [null, "trips"], "trips", "home")).toEqual({ how: "push" });
  });
});

describe("fitCrumbs", () => {
  const steps = [
    { id: null, label: "Drive" },
    { id: "a", label: "Lvl1" },
    { id: "b", label: "Lvl2" },
    { id: "c", label: "Lvl3" },
  ];
  it("shows everything when it fits", () => {
    const f = fitCrumbs(steps, 1000);
    expect(f.hidden).toEqual([]);
    expect(f.tail.map((c) => c.label)).toEqual(["Lvl1", "Lvl2", "Lvl3"]);
  });
  it("always keeps the Drive and the current folder, folding the middle into one hidden group", () => {
    const f = fitCrumbs(steps, 200);
    expect(f.head.map((c) => c.label)).toEqual(["Drive"]);
    expect(f.tail[f.tail.length - 1].label).toBe("Lvl3");
    expect([...f.hidden, ...f.tail].map((c) => c.label)).toEqual(["Lvl1", "Lvl2", "Lvl3"]);
    expect(f.hidden.length).toBeGreaterThan(0);
  });
  it("still shows the current folder when nothing else fits", () => {
    const f = fitCrumbs(steps, 10);
    expect(f.tail.map((c) => c.label)).toEqual(["Lvl3"]);
    expect(f.hidden.map((c) => c.label)).toEqual(["Lvl1", "Lvl2"]);
  });
});

describe("whereWords", () => {
  it("names a file's folder path in the details' words", () => {
    const tree = buildTree([folder("d", "Downloads"), folder("t", "Travel", "d")]);
    expect(whereWords(tree, file("x", 1, "t"))).toBe("Drive › Downloads › Travel");
  });
});

describe("the Drive's tiles under a file's preview", () => {
  it("are not controls of the preview, so its arrow keys still step between files", () => {
    const tile = { tagName: "DIV", id: domId("a"), getAttribute: (n: string) => (n === "role" ? "option" : null), parentElement: null };
    expect(isTile(tile)).toBe(true);
    expect(keyIsAControls({ key: "ArrowRight", target: tile }, isTile)).toBe(false);
    expect(keyIsAControls({ key: "ArrowRight", target: tile })).toBe(true);
  });
});
