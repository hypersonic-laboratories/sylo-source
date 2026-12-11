// What the zip reader says of an entry that is not what it looks like: a symbolic link, and a size that lies.
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";
import { LIMITS, listZip, newTally, readBytes } from "./bundle";
import { source } from "./export.fixtures";
import { musePack, patchEntry } from "./muse.fixtures";
import { openZip, type Zip, type ZipEntry, ZipProblem } from "./zip";

describe("the zip reader's view of an entry", () => {
  it("marks a symbolic link, which only a Unix mode in the entry's attributes says, and no other entry", async () => {
    const zip = await openZip(source(musePack({ hostile: true })));
    expect(zip.entries.filter((entry) => entry.link).map((entry) => entry.name)).toEqual(["links/passwd"]);
  });

  it("reads an entry no further than the size it declares, so an entry that lies small is cut, never inflated into memory", async () => {
    const bytes = zipSync({ "memory/2026-01-01.md": [strToU8("a".repeat(1_000_000)), { level: 6 }] });
    patchEntry(bytes, "memory/2026-01-01.md", (view, at) => view.setUint32(at + 24, 10, true));
    const zip = await openZip(source(bytes));
    const entry = zip.entries[0];
    if (entry === undefined) throw new Error("no entry");
    expect(entry.size).toBe(10);
    expect((await zip.read(entry)).length).toBeLessThanOrEqual(10);
  });

  const NAME = "memory/2026-01-01.md";
  const sized = async (level: 0 | 6, body: string, change: (view: DataView, at: number) => void) => {
    const bytes = zipSync({ [NAME]: [strToU8(body), { level }] });
    patchEntry(bytes, NAME, change);
    const zip = await openZip(source(bytes));
    const entry = zip.entries[0];
    if (entry === undefined) throw new Error("no entry");
    return { zip, entry };
  };

  it("refuses a stored entry whose packed bytes are not the size it declares: a few bytes declared for megabytes held", async () => {
    // the reported case: size 10, packed 5 MB, stored
    const { zip, entry } = await sized(0, "a".repeat(5 * 1024 * 1024), (view, at) => view.setUint32(at + 24, 10, true));
    expect(entry).toMatchObject({ method: 0, size: 10 });
    expect(entry.packed).toBe(5 * 1024 * 1024);
    await expect(zip.read(entry)).rejects.toMatchObject({ why: "damaged" });
  });

  it("refuses a deflated entry that packs to more than deflate can give for the size it declares", async () => {
    const { zip, entry } = await sized(6, "a".repeat(5 * 1024 * 1024), (view, at) => view.setUint32(at + 24, 10, true));
    await expect(zip.read(entry)).rejects.toMatchObject({ why: "damaged" });
  });

  it("refuses a deflated entry that declares more than deflate can ever expand to", async () => {
    const { zip, entry } = await sized(6, "a".repeat(100_000), (view, at) => view.setUint32(at + 24, 200 * 1024 * 1024, true));
    await expect(zip.read(entry)).rejects.toMatchObject({ why: "damaged" });
  });

  it("refuses an entry whose packed bytes run past the end of the archive, before asking for them", async () => {
    const { zip, entry } = await sized(0, "hello world", (view, at) => {
      view.setUint32(at + 20, 200 * 1024 * 1024, true);
      view.setUint32(at + 24, 200 * 1024 * 1024, true);
    });
    await expect(zip.read(entry)).rejects.toMatchObject({ why: "damaged" });
  });

  it("refuses an entry over the cap the caller gives, however it was declared, and reads one under it whole", async () => {
    const { zip, entry } = await sized(0, "x".repeat(2000), () => undefined);
    await expect(zip.read(entry, 1000)).rejects.toBeInstanceOf(ZipProblem);
    await expect(zip.read(entry, 1000)).rejects.toMatchObject({ why: "entry_too_big" });
    expect((await zip.read(entry, 4000)).length).toBe(2000);
  });
});

// The one place an entry is opened (./bundle `readBytes`) holds its limits to the bytes that came back, whatever a reader returns.
describe("the bundle's reading of an entry", () => {
  const entry = (size: number, packed = size): ZipEntry => ({ name: "memory/a.md", method: 0, packed, size, offset: 0, link: false });
  const zipOf = (give: (entry: ZipEntry) => Uint8Array): Zip => ({ entries: [], read: async (each) => give(each) });

  it("counts a file over its cap without opening it", async () => {
    const tally = newTally();
    const zip = zipOf(() => {
      throw new Error("opened");
    });
    expect(await readBytes(zip, { path: "memory/a.md", entry: entry(LIMITS.text + 1) }, tally)).toBeUndefined();
    expect(tally.files.too_big).toBe(1);
  });

  it("holds the cap to the bytes read, not the size said, and counts what was opened toward the archive's total", async () => {
    const tally = newTally();
    const lying = zipOf(() => new Uint8Array(LIMITS.text + 5));
    expect(await readBytes(lying, { path: "memory/a.md", entry: entry(10) }, tally)).toBeUndefined();
    expect(tally.files.too_big).toBe(1);
    const honest = zipOf((each) => new Uint8Array(each.size));
    await readBytes(honest, { path: "memory/b.md", entry: entry(1000) }, tally);
    expect(tally.bytes).toBe(1000);
    tally.bytes = LIMITS.inflated;
    await expect(readBytes(honest, { path: "memory/c.md", entry: entry(1) }, tally)).rejects.toMatchObject({ why: "archive_too_big" });
  });

  it("lists a bigger file and more entries when the caller widens them, and refuses past a pack's own limits otherwise", () => {
    const many = Array.from({ length: LIMITS.entries + 1 }, (_, index) => ({ ...entry(10), name: `f${index}.json` }));
    expect(() => listZip(many)).toThrow(ZipProblem);
    expect(listZip(many, { entries: Number.POSITIVE_INFINITY }).items).toHaveLength(many.length);
    expect(listZip([entry(LIMITS.file + 1, LIMITS.file)]).files.too_big).toBe(1);
    expect(listZip([entry(LIMITS.file + 1, LIMITS.file)], { file: LIMITS.file * 2 }).items).toHaveLength(1);
  });
});

// Every adapter, present and to come, opens an entry through `readBytes` and no other way: the hardened reader is the only door.
describe("who opens an archive's entries", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readdirSync(path: string): string[]; readFileSync(path: string, encoding: "utf8"): string };
  const folder = filePathOf(new URL(".", import.meta.url));

  it("is the bundle's reader alone, outside the zip reader itself and the tests", () => {
    const callers = fs
      .readdirSync(folder)
      .filter((name) => /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) && !/\.fixtures\.ts$/u.test(name) && name !== "zip.ts")
      .filter((name) => /\bzip\.read\(/u.test(fs.readFileSync(`${folder}${name}`, "utf8")));
    expect(callers).toEqual(["bundle.ts"]);
  });
});
