// The zip reader: the listing from the end of the file, one entry read by its range alone, stored and deflated entries, Zip64 records, and what a file
// that is not a zip (or is cut short) does. The archives are made here, byte for byte where the format needs it.
import { strToU8 } from "fflate";
import { describe, expect, it } from "vitest";

import { source, zip } from "./export.fixtures";
import { looksLikeZip, MAX_ENTRY_BYTES, openZip, ZipProblem } from "./zip";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** A zip with one stored file whose records are the Zip64 ones: sizes and offset in the extra field, the end record behind a Zip64 end record. */
function zip64(name: string, body: string): Uint8Array {
  const data = strToU8(body);
  const nameBytes = strToU8(name);
  const out: number[] = [];
  const u16 = (n: number) => out.push(n & 0xff, (n >> 8) & 0xff);
  const u32 = (n: number) => out.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  const u64 = (n: number) => {
    u32(n);
    u32(0);
  };
  // local header, sizes in the Zip64 extra field
  u32(0x04034b50);
  u16(45);
  u16(0);
  u16(0);
  u16(0);
  u16(0);
  u32(0);
  u32(0xffffffff);
  u32(0xffffffff);
  u16(nameBytes.length);
  u16(20);
  out.push(...nameBytes);
  u16(1);
  u16(16);
  u64(data.length);
  u64(data.length);
  out.push(...data);
  const directoryAt = out.length;
  // central directory entry: sizes and offset all in the Zip64 extra field
  u32(0x02014b50);
  u16(45);
  u16(45);
  u16(0);
  u16(0);
  u16(0);
  u16(0);
  u32(0);
  u32(0xffffffff);
  u32(0xffffffff);
  u16(nameBytes.length);
  u16(28);
  u16(0);
  u16(0);
  u16(0);
  u32(0);
  u32(0xffffffff);
  out.push(...nameBytes);
  u16(1);
  u16(24);
  u64(data.length);
  u64(data.length);
  u64(0);
  const directorySize = out.length - directoryAt;
  const recordAt = out.length;
  u32(0x06064b50);
  u64(44);
  u16(45);
  u16(45);
  u32(0);
  u32(0);
  u64(1);
  u64(1);
  u64(directorySize);
  u64(directoryAt);
  u32(0x07064b50);
  u32(0);
  u64(recordAt);
  u32(1);
  u32(0x06054b50);
  u16(0xffff);
  u16(0xffff);
  u16(0xffff);
  u16(0xffff);
  u32(0xffffffff);
  u32(0xffffffff);
  u16(0);
  return Uint8Array.from(out);
}

describe("openZip", () => {
  it("lists the files and reads each by its own range, stored or deflated", async () => {
    // a picture-sized file beside the text: it must never be read
    const bytes = zip(
      {
        "a/one.json": strToU8('{"one":1}'),
        "two.txt": strToU8("two ".repeat(500)),
        "big.bin": Uint8Array.from({ length: 400_000 }, (_, i) => (i * 7919) % 251),
      },
      0,
    );
    const reads: number[] = [];
    const src = source(bytes);
    const spy = { ...src, read: async (start: number, length: number) => (reads.push(length), src.read(start, length)) };
    const archive = await openZip(spy);
    expect(archive.entries.map((e) => e.name).sort()).toEqual(["a/one.json", "big.bin", "two.txt"]);
    const two = archive.entries.find((e) => e.name === "two.txt");
    if (two === undefined) throw new Error("missing");
    expect(text(await archive.read(two))).toBe("two ".repeat(500));
    // the archive is never read whole: the end, the directory, a header and the entry; the big file is not read at all
    expect(reads.reduce((a, b) => a + b, 0)).toBeLessThan(bytes.length / 2);
    const stored = await openZip(source(zip({ "s.txt": strToU8("stored") }, 0)));
    const entry = stored.entries[0];
    if (entry === undefined) throw new Error("missing");
    expect(entry.method).toBe(0);
    expect(text(await stored.read(entry))).toBe("stored");
  });

  it("reads the Zip64 records: sizes and offset in the extra field, the end record behind a Zip64 end record", async () => {
    const archive = await openZip(source(zip64("conversations.json", '[{"ok":true}]')));
    expect(archive.entries).toHaveLength(1);
    const entry = archive.entries[0];
    if (entry === undefined) throw new Error("missing");
    expect(entry.name).toBe("conversations.json");
    expect(text(await archive.read(entry))).toBe('[{"ok":true}]');
  });

  it("refuses what is not a zip, a zip cut short, and an entry too big to hold", async () => {
    expect(await looksLikeZip(source(strToU8("[]".repeat(30))))).toBe(false);
    await expect(openZip(source(strToU8("not a zip at all, just words that go on for a while")))).rejects.toMatchObject({ why: "not_a_zip" });
    const bytes = zip({ "a.txt": strToU8("hello world ".repeat(100)) });
    expect(await looksLikeZip(source(bytes))).toBe(true);
    await expect(openZip(source(bytes.slice(0, bytes.length - 30)))).rejects.toBeInstanceOf(ZipProblem);
    const archive = await openZip(source(bytes));
    const entry = archive.entries[0];
    if (entry === undefined) throw new Error("missing");
    await expect(archive.read({ ...entry, size: MAX_ENTRY_BYTES + 1 })).rejects.toMatchObject({ why: "entry_too_big" });
    await expect(archive.read({ ...entry, method: 12 })).rejects.toMatchObject({ why: "unsupported" });
  });
});
