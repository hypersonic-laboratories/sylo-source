// The sticker images are whole and small: every catalog sticker has an image for every species, the listing matches the disk, and each
// image is 30 KB at most (a book of 35 stays about a megabyte).
import { EVERY_STICKER } from "@sylo/protocol/client/stickers";
import { describe, expect, it } from "vitest";

import { SPECIES } from "../../../presence/rig/species";
import { STICKER_IMAGE_IDS } from "./images";

// the app's tests have no Node types: the few calls this one makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  existsSync(path: string): boolean;
  readdirSync(path: string): string[];
  statSync(path: string): { isDirectory(): boolean; size: number };
};
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const ROOT = url.fileURLToPath(new URL("../../../../assets/stickers", import.meta.url));

const KB = 1024;
const BUDGET = 30 * KB;

describe("the sticker images", () => {
  it.each(SPECIES.map((sp) => sp.id))("has every catalog sticker for %s", (species) => {
    const have = new Set(STICKER_IMAGE_IDS[species] ?? []);
    expect(EVERY_STICKER.map((s) => s.id).filter((id) => !have.has(id))).toEqual([]);
  });

  it("lists every image on disk, and only those", () => {
    const onDisk: Record<string, string[]> = {};
    for (const sp of fs.existsSync(ROOT) ? fs.readdirSync(ROOT) : []) {
      if (!fs.statSync(`${ROOT}/${sp}`).isDirectory()) continue;
      onDisk[sp] = fs
        .readdirSync(`${ROOT}/${sp}`)
        .filter((f) => f.endsWith(".webp"))
        .map((f) => f.slice(0, -".webp".length))
        .sort();
    }
    expect(Object.fromEntries(Object.entries(STICKER_IMAGE_IDS).map(([sp, ids]) => [sp, [...(ids ?? [])]]))).toEqual(onDisk);
  });

  it("keeps every image within 30 KB", () => {
    const over = Object.entries(STICKER_IMAGE_IDS).flatMap(([sp, ids]) =>
      (ids ?? [])
        .map((id) => ({ file: `${sp}/${id}.webp`, bytes: fs.statSync(`${ROOT}/${sp}/${id}.webp`).size }))
        .filter((x) => x.bytes > BUDGET)
        .map((x) => `${x.file}: ${Math.ceil(x.bytes / KB)} KB`),
    );
    expect(over).toEqual([]);
  });
});
