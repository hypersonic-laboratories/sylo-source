// The archive writer on its own: stored entries any reader opens, written in parts, with UTF-8 names, an empty one among them; CRC-32 as
// ISO 3309 has it; what is written read back from where it lies; and no second entry while one is open, nor one past what a plain archive
// counts.
import { describe, expect, it } from "vitest";
import { unzip } from "./test-export.ts";
import { ArchiveTooLarge, crc32, memorySink, ZipWriter } from "./zip.ts";

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const NOW = Date.UTC(2026, 9, 14, 9, 0, 0);

describe("the archive", () => {
  it("takes CRC-32's check value", () => {
    expect(crc32(utf8("123456789"))).toBe(0xcbf4_3926);
    expect(crc32(utf8("6789"), crc32(utf8("12345")))).toBe(0xcbf4_3926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("holds every entry whole, written in parts or at once, with names in UTF-8, and an empty one", async () => {
    const sink = memorySink();
    const zip = new ZipWriter(sink, NOW);
    const entry = await zip.begin("conversation/Café ☕ (t1).md");
    await entry.write(utf8("first part, "));
    await entry.write(utf8("second part"));
    await entry.end();
    await zip.add("empty.txt", new Uint8Array());
    await zip.add("data/x.jsonl", utf8('{"a":1}\n'));
    await zip.finish();
    expect([...unzip(sink.bytes())]).toEqual([
      ["conversation/Café ☕ (t1).md", "first part, second part"],
      ["empty.txt", ""],
      ["data/x.jsonl", '{"a":1}\n'],
    ]);
  });

  it("reads back what an entry holds from where it said it lies", async () => {
    const zip = new ZipWriter(memorySink(), NOW);
    await zip.add("before", utf8("xyz"));
    const entry = await zip.begin("spool");
    const at = entry.position;
    await entry.write(utf8("hello"));
    const next = entry.position;
    await entry.write(utf8("world"));
    expect(new TextDecoder().decode(await zip.read(at, 5))).toBe("hello");
    expect(new TextDecoder().decode(await zip.read(next, 5))).toBe("world");
  });

  it("dates each entry by this device's calendar", async () => {
    const sink = memorySink();
    const zip = new ZipWriter(sink, new Date(2026, 9, 14, 9, 30, 42).getTime());
    await zip.add("a", utf8("a"));
    await zip.finish();
    const view = new DataView(sink.bytes().buffer);
    expect(view.getUint16(10, true)).toBe((9 << 11) | (30 << 5) | 21);
    expect(view.getUint16(12, true)).toBe(((2026 - 1980) << 9) | (10 << 5) | 14);
  });

  it("takes no second entry while one is open, and nothing after it is finished", async () => {
    const zip = new ZipWriter(memorySink(), NOW);
    const entry = await zip.begin("open");
    await expect(zip.begin("second")).rejects.toThrow();
    await expect(zip.finish()).rejects.toThrow();
    await entry.end();
    await zip.finish();
    await expect(zip.begin("late")).rejects.toThrow();
  });

  it("refuses an entry past what an archive without ZIP64 counts, rather than writing one wrong", async () => {
    const quiet = { append: async () => undefined, read: async () => new Uint8Array() };
    const zip = new ZipWriter(quiet, NOW);
    // 0xffff in the end record's counts tells a reader to look for ZIP64's: the most a plain archive says is one fewer
    for (let index = 0; index < 0xfffe; index += 1) {
      await zip.add("e", new Uint8Array());
    }
    await expect(zip.begin("one too many")).rejects.toBeInstanceOf(ArchiveTooLarge);
  });

  it("refuses to grow past 4 GiB, before it reads a byte of what would take it there, and writes nothing after", async () => {
    const appended: number[] = [];
    const quiet = { append: async (bytes: Uint8Array) => void appended.push(bytes.length), read: async () => new Uint8Array() };
    const zip = new ZipWriter(quiet, NOW);
    const entry = await zip.begin("big");
    const huge = { length: 0xffff_ffff } as unknown as Uint8Array;
    await expect(entry.write(huge)).rejects.toBeInstanceOf(ArchiveTooLarge);
    const before = appended.length;
    await expect(entry.write(utf8("more"))).rejects.toThrow();
    await expect(entry.end()).rejects.toThrow();
    await expect(zip.finish()).rejects.toThrow();
    expect(appended).toHaveLength(before);
  });

  it("writes nothing more once its sink failed: no entry, no end, no central directory", async () => {
    let appends = 0;
    const failing = {
      append: async () => {
        appends += 1;
        if (appends === 2) {
          throw new Error("disk full");
        }
      },
      read: async () => new Uint8Array(),
    };
    const zip = new ZipWriter(failing, NOW);
    const entry = await zip.begin("a");
    await expect(entry.write(utf8("x"))).rejects.toThrow("disk full");
    await expect(entry.end()).rejects.toThrow();
    await expect(zip.begin("b")).rejects.toThrow();
    await expect(zip.add("c", utf8("c"))).rejects.toThrow();
    await expect(zip.finish()).rejects.toThrow();
    expect(appends).toBe(2);
  });

  it("refuses a name longer than a header can say", async () => {
    const zip = new ZipWriter(memorySink(), NOW);
    await expect(zip.begin("x".repeat(0x1_0000))).rejects.toThrow();
    await expect(zip.begin("é".repeat(0x8000))).rejects.toThrow();
    await zip.add("x".repeat(0xffff), utf8("fine"));
  });
});
