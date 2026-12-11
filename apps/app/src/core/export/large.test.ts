// A large account, measured: 20,000 messages of 1 KB each (20 MB of words) through the whole export, the archive spooled to a file on
// disk as a phone writes it, and the heap looked at once every message is read and placed. The assembler keeps only an index of where
// each message lies, never the words: what stays on the heap is a small part of what was read, and each conversation file is built by
// reading its messages back from the spool.
import { describe, expect, it } from "vitest";
import { assemble } from "./assemble.ts";
import type { ExportRecords, ListedRecord } from "./records.ts";
import { account, NOW } from "./test-export.ts";
import { type ExportSink, ZipWriter } from "./zip.ts";

interface NodeFs {
  mkdtempSync(prefix: string): string;
  openSync(path: string, flags: string): number;
  writeSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number;
  readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number;
  closeSync(fd: number): void;
  rmSync(path: string, options: { readonly recursive: true; readonly force: true }): void;
  fstatSync(fd: number): { readonly size: number };
}

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as NodeFs;
const os = node.getBuiltinModule("node:os") as { tmpdir(): string };
const v8 = node.getBuiltinModule("node:v8") as { setFlagsFromString(flags: string): void };
const vm = node.getBuiltinModule("node:vm") as { runInNewContext(code: string): unknown };
const process = node as unknown as { memoryUsage(): { readonly heapUsed: number } };

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc") as () => void;
const heap = (): number => {
  gc();
  gc();
  return process.memoryUsage().heapUsed;
};

/** The archive as a file on disk, appended to and read back at a position, as a phone's handle does. */
function diskSink(path: string): ExportSink & { readonly reads: () => number; readonly close: () => void; readonly bytes: () => Uint8Array } {
  const fd = fs.openSync(path, "w+");
  let size = 0;
  let reads = 0;
  return {
    append: async (bytes) => {
      fs.writeSync(fd, bytes, 0, bytes.length, size);
      size += bytes.length;
    },
    read: async (offset, length) => {
      reads += 1;
      const out = new Uint8Array(length);
      fs.readSync(fd, out, 0, length, offset);
      return out;
    },
    reads: () => reads,
    close: () => fs.closeSync(fd),
    bytes: () => {
      const out = new Uint8Array(fs.fstatSync(fd).size);
      fs.readSync(fd, out, 0, out.length, 0);
      return out;
    },
  };
}

const flat = (text: string): string => new TextDecoder().decode(new TextEncoder().encode(text));

const COUNT = 20_000;
const WORDS = 1000;

describe("a large account", () => {
  it("exports 20,000 messages holding only a small index of them, and builds each file from the spool", { timeout: 120_000 }, async () => {
    const { seal, device } = await account();
    const filler = "x".repeat(WORDS - 12);
    const threads = ["a", "b", "c"];
    // sealed once and kept in the order the backend lists them, by id as text: this is the backend's memory, not the export's
    const sealed: ListedRecord[] = Array.from({ length: COUNT }, (_, index) => {
      const seq = index + 1;
      const thread = seq % 4 === 0 ? { thread: threads[seq % 3] } : {};
      const text = `${String(seq).padStart(10, "0")} ${filler}`;
      const record = seal("conversation", "message", `s-${seq}`, {
        v: 1,
        store: "s",
        seq,
        at: NOW - COUNT + seq,
        from: "person",
        text,
        clientMessageId: "c",
        ...thread,
      });
      // as a listing's JSON gives it: one flat string, not the rope building it left
      return { id: record.id, version: 1, at: NOW, envelope: flat(record.envelope ?? "") };
    }).sort((a, b) => (a.id < b.id ? -1 : 1));
    const where = new Map(sealed.map((record, index) => [record.id, index]));
    const records: ExportRecords = {
      list: async (scope, kind, after) => {
        if (scope !== "conversation" || kind !== "message") {
          return { records: [] };
        }
        const from = after === undefined ? 0 : (where.get(after) ?? sealed.length) + 1;
        const page = sealed.slice(from, from + 100);
        const next = from + 100 < sealed.length ? page.at(-1)?.id : undefined;
        return { records: page, ...(next === undefined ? {} : { next }) };
      },
      open: (scope, ctx, envelope) => device.openRecord(scope, ctx, envelope),
    };
    const dir = fs.mkdtempSync(`${os.tmpdir()}/sylo-export-test-`);
    const sink = diskSink(`${dir}/archive.zip`);
    try {
      const before = heap();
      let placed: number | undefined;
      const outcome = await assemble({
        records,
        zip: new ZipWriter(sink, NOW),
        now: NOW,
        madeOn: { id: "d", platform: "web", words: "a browser" },
        progress: (progress) => {
          if (progress.phase === "writing" && placed === undefined) {
            placed = heap() - before;
          }
        },
      });
      expect(outcome).toMatchObject({ messages: COUNT, sideChats: 3, unopened: 0 });
      // 20 MB of words were read and written; what stays on the heap once every message is placed is the index of where each lies
      // (measured at 1.4 MB for 20,000 messages; holding the words would be 20 MB or more)
      expect(placed).toBeLessThan(8e6);
      // each message was read back from the spool once, to write its conversation file
      expect(sink.reads()).toBe(COUNT);
      expect(sink.bytes().length).toBeGreaterThan(2 * COUNT * WORDS);
    } finally {
      sink.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
