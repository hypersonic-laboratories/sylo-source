import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { clickIntent, menuActs, menuTargets } from "./wide-clicks";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const wide = code(fs.readFileSync(filePathOf(new URL("./LibraryWide.tsx", import.meta.url)), "utf8"));

const all = { count: 1, writable: true, canMove: true, canRename: true, saveable: 1, shareable: true };

describe("a click in the wide Drive", () => {
  it("opens on a plain click, picks with ⌘/Ctrl or Shift", () => {
    expect(clickIntent({})).toBe("open");
    expect(clickIntent({ meta: true })).toBe("select");
    expect(clickIntent({ shift: true })).toBe("select");
  });

  it("is wired to open (a folder goes in, a file routes to its page), with no double click and no pane docked by a pick", () => {
    expect(wide).toMatch(/const openEntry = \(id: string\) => \(tree\.node\(id\) \? nav\.go\(id\) : open\(id\)\)/);
    expect(wide).toMatch(/router\.push\(`\/file\/\$\{encodeURIComponent\(id\)\}`/);
    expect(wide).toMatch(/clickIntent\(\{ meta, shift \}\) === "select"/);
    expect(wide).not.toMatch(/onSecondClick|DOUBLE_MS|\.detail\b/);
    expect(wide).toMatch(/const paneOpen = inspector !== null \|\| detailN > 0/);
    expect(wide).not.toMatch(/paneOpen = [^;]*pickedN/);
  });
});

describe("the item menu", () => {
  it("lists Open, Move, Rename, Details, Download, Share and Move to Trash for one file", () => {
    expect(menuActs(all)).toEqual(["open", "move", "rename", "details", "download", "share", "trash"]);
  });

  it("leaves out what does not apply: a folder has no Download or Share, several have no Open or Rename, a read-only Drive only Details and Download", () => {
    expect(menuActs({ ...all, saveable: 0, shareable: false })).toEqual(["open", "move", "rename", "details", "trash"]);
    expect(menuActs({ ...all, count: 3 })).toEqual(["move", "details", "download", "trash"]);
    expect(menuActs({ ...all, writable: false })).toEqual(["open", "details", "download", "share"]);
  });

  it("is about the whole selection when the item is one of several picked, else the item alone", () => {
    expect(menuTargets(["a", "b", "c"], "b")).toEqual(["a", "b", "c"]);
    expect(menuTargets(["a", "b"], "z")).toEqual(["z"]);
    expect(menuTargets(["a"], "a")).toEqual(["a"]);
  });

  it("opens from a right click, the ⋯ and the Menu key", () => {
    expect(wide).toMatch(/addEventListener\("contextmenu"/);
    expect(wide).toMatch(/e\.key === "ContextMenu"/);
    expect(wide).toMatch(/nativeID=\{`more-\$\{id\}`\}/);
    expect(wide).toContain("<BarMenu");
  });
});
