// What the New sheet offers: Upload files, Upload photo (phones), New folder, with the glyphs the web build's icon cut keeps.
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});

import glyphs from "../../../assets/fonts/material-symbols-glyphs.json";
import { addMenu } from "./add-menu";

const noop = () => undefined;
const kept = new Set<string>(Object.keys(glyphs));

describe("the New sheet's rows", () => {
  it("are Upload files, Upload photo and New folder, in that order", () => {
    const menu = addMenu({ upload: noop, photos: noop, newFolder: noop });
    expect(menu.label).toBe("New");
    expect(menu.items.map((i) => [i.key, i.label])).toEqual([
      ["upload", "Upload files"],
      ["photos", "Upload photo"],
      ["folder", "New folder"],
    ]);
  });
  it("draw glyphs the web icon cut has, so none is an empty box", () => {
    const menu = addMenu({ upload: noop, photos: noop, newFolder: noop, select: noop });
    for (const item of menu.items) expect(kept.has(item.icon.material), item.icon.material).toBe(true);
    expect(["upload_file", "create_new_folder"].every((n) => kept.has(n))).toBe(true);
    expect(kept.has("drive_file_move")).toBe(true);
  });
});
