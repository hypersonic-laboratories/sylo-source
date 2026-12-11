// The phone's shelf for kept backgrounds (./shelf.native.ts), over a stand-in for the phone's files: a write that fails must leave what was there.
// With no room on the phone, the list was emptied before the write that then failed, and the next launch (a list that does not open) deleted every
// picture kept.
import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ files: new Map<string, Uint8Array>(), full: false, cut: false }));

vi.mock("expo-file-system", () => {
  class Directory {
    readonly uri: string;
    constructor(parent: string | { uri: string }, name?: string) {
      const base = typeof parent === "string" ? parent : parent.uri;
      this.uri = name === undefined ? base : `${base}/${name}`;
    }
    get exists(): boolean {
      return true;
    }
    create(): void {}
    list(): File[] {
      return [...disk.files.keys()].filter((path) => path.startsWith(`${this.uri}/`)).map((path) => new File(path));
    }
    delete(): void {
      for (const path of [...disk.files.keys()]) if (path.startsWith(`${this.uri}/`)) disk.files.delete(path);
    }
  }
  class File {
    uri: string;
    constructor(parent: string | { uri: string }, name?: string) {
      const base = typeof parent === "string" ? parent : parent.uri;
      this.uri = name === undefined ? base : `${base}/${name}`;
    }
    get name(): string {
      return this.uri.slice(this.uri.lastIndexOf("/") + 1);
    }
    get exists(): boolean {
      return disk.files.has(this.uri);
    }
    // as the phone's own: a file is made empty (one that is there is taken away first), then written
    create(options?: { overwrite?: boolean }): void {
      if (disk.files.has(this.uri) && options?.overwrite !== true) throw new Error("exists");
      disk.files.set(this.uri, new Uint8Array());
    }
    write(bytes: Uint8Array): void {
      if (disk.full) throw new Error("ENOSPC");
      disk.files.set(this.uri, bytes.slice());
    }
    bytesSync(): Uint8Array {
      const bytes = disk.files.get(this.uri);
      if (bytes === undefined) throw new Error("ENOENT");
      return bytes;
    }
    delete(): void {
      disk.files.delete(this.uri);
    }
    moveSync(to: File, options?: { overwrite?: boolean }): void {
      const bytes = disk.files.get(this.uri);
      if (bytes === undefined) throw new Error("ENOENT");
      if (disk.files.has(to.uri)) {
        if (options?.overwrite !== true) throw new Error("exists");
        disk.files.delete(to.uri);
      }
      // the phone stopped here: the old file taken away, the new one not yet in its place
      if (disk.cut) throw new Error("stopped");
      disk.files.set(to.uri, bytes);
      disk.files.delete(this.uri);
      this.uri = to.uri;
    }
  }
  return { Directory, File, Paths: { document: "/doc" } };
});

import { Keeper, type PictureSeal } from "@/design/backdrop/keeper";
import { fixturePhoto } from "@/dev/backdrop-scenes";

import { openShelf } from "./shelf.native";

const seal: PictureSeal = { seal: (_slot, plain) => plain.map((b) => b ^ 0x5a), open: (_slot, envelope) => envelope.map((b) => b ^ 0x5a) };
const JPEG = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, n, n + 1, n + 2]);
function record() {
  const photo = fixturePhoto("sunset");
  if (photo === null) throw new Error("no scene");
  const { uri: _uri, original: _original, id: _id, ...rest } = photo;
  return rest;
}
const LIST = "/doc/backgrounds-kept/list.sealed";

describe("a phone's shelf for kept backgrounds", () => {
  beforeEach(() => {
    disk.files.clear();
    disk.full = false;
    disk.cut = false;
  });

  it("with no room on the phone, a change that cannot be written leaves the list as it was: the pictures are there at the next launch", async () => {
    const first = new Keeper((await openShelf(seal)).shelf, seal);
    const a = first.add(record(), { original: JPEG(1) }, 1_000);
    first.add(record(), { original: JPEG(3), shown: JPEG(5) }, 2_000);
    const before = disk.files.get(LIST)?.slice();
    expect(before?.length).toBeGreaterThan(0);
    disk.full = true;
    expect(a && first.choose(a.id)).toBe(false);
    // the list on the disk is the one before, to the byte, and nothing half-written lies beside it
    expect(disk.files.get(LIST)).toEqual(before);
    expect([...disk.files.keys()].some((path) => path.endsWith(".part"))).toBe(false);
    disk.full = false;
    const second = new Keeper((await openShelf(seal)).shelf, seal);
    expect(second.list.items).toHaveLength(2);
    expect(a && second.shown(a.id)).toEqual(JPEG(1));
  });

  it("a new picture that cannot be written whole leaves no file of its name", async () => {
    const keeper = new Keeper((await openShelf(seal)).shelf, seal);
    keeper.add(record(), { original: JPEG(1) }, 1_000);
    const names = [...disk.files.keys()].sort();
    disk.full = true;
    expect(keeper.add(record(), { original: JPEG(7) }, 2_000)).toBeNull();
    expect([...disk.files.keys()].sort()).toEqual(names);
  });

  it("a phone that stopped between taking the old list away and moving the new one in opens with the new one", async () => {
    const first = new Keeper((await openShelf(seal)).shelf, seal);
    const a = first.add(record(), { original: JPEG(1) }, 1_000);
    const b = first.add(record(), { original: JPEG(3) }, 2_000);
    disk.cut = true;
    // the old list is gone and the new one is not in its place: the new one, written whole, is still on the disk under its other ending
    expect(a && first.choose(a.id)).toBe(false);
    disk.cut = false;
    expect(disk.files.has(LIST)).toBe(false);
    expect([...disk.files.keys()].some((path) => path.endsWith(".part"))).toBe(true);
    const second = new Keeper((await openShelf(seal)).shelf, seal);
    expect(second.list.items.map((it) => it.id).sort()).toEqual([a?.id, b?.id].sort());
    expect(disk.files.has(LIST)).toBe(true);
  });
});
