// A file put onto your Sylo's computer as a stream (the browser-box spec, rules 204 to 207), as the broker writes it into a folder of the test's own:
// parts written as they come and checked whole, placed only then, and nothing left behind by a stream that fails, waits too long or is dropped.
// POSIX alone, as the box is, so a Windows checkout skips it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  COMPUTER_PART_BYTES,
  COMPUTER_STREAM_DISK_ROOM,
  MAX_COMPUTER_PUT_BYTES,
  MAX_COMPUTER_STREAM_BYTES,
  MAX_COMPUTER_STREAMS,
  readBoxComputerStream,
} from "@sylo/protocol/box/ops";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CallEnded, type RunningCall } from "./calls.ts";
import { Computer } from "./computer.ts";
import { type PartWrite, STAGED_PREFIX, type StreamsOptions } from "./computer-put.ts";

const POSIX = process.platform !== "win32";
const IDLE_MS = 200;

let root: string;
let folder: string;
let computer: Computer;
let free: number | undefined;
const ROOMY = 1e12;
let next = 1;

function call(args: Record<string, unknown>): RunningCall {
  return {
    callId: `c${next++}`,
    op: "computer_put",
    args,
    deadline: Date.now() + 60_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor: 43,
  };
}

/** A file of `size` bytes that differ part to part, and its SHA-256. */
function file(size: number): { bytes: Buffer; sha256: string } {
  const bytes = Buffer.alloc(size);
  for (let at = 0; at < size; at++) {
    bytes[at] = (at * 31 + (at >> 14)) & 0xff;
  }
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** Part `n` of a stream of `bytes`: `sha256` on the first, `stream` on the rest. */
function part(name: string, bytes: Buffer, n: number, named: { sha256?: string; stream?: string }, size = bytes.length): RunningCall {
  const parts = Math.ceil(size / COMPUTER_PART_BYTES);
  const data = bytes.subarray((n - 1) * COMPUTER_PART_BYTES, n * COMPUTER_PART_BYTES).toString("base64url");
  return call({ name, part: n, parts, size, data, ...(n === 1 ? { sha256: named.sha256 } : { stream: named.stream }) });
}

/** Opens a stream with its first part and answers its id. */
async function open(name: string, bytes: Buffer, sha256: string): Promise<string> {
  const answer = readBoxComputerStream(await computer.call(part(name, bytes, 1, { sha256 })));
  if (answer?.stream === undefined) {
    throw new Error("no stream");
  }
  return answer.stream;
}

/** Every part after the first, then the last's answer. */
async function rest(name: string, bytes: Buffer, stream: string, from = 2): Promise<string> {
  const parts = Math.ceil(bytes.length / COMPUTER_PART_BYTES);
  let text = "";
  for (let n = from; n <= parts; n++) {
    text = await computer.call(part(name, bytes, n, { stream }));
  }
  return text;
}

async function ended(promise: Promise<unknown>): Promise<CallEnded> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CallEnded) {
      return error;
    }
    throw error;
  }
  throw new Error("the call answered");
}

const staged = (): string[] => readdirSync(folder).filter((name) => name.startsWith(STAGED_PREFIX));
const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sylo-computer-put-test-"));
  folder = join(root, "home", "Sylo");
  mkdirSync(folder, { recursive: true });
  free = ROOMY;
  computer = boxWith({});
});

/** The broker's computer with the test's own hooks for its streams. */
function boxWith(hooks: Omit<StreamsOptions, "folder" | "idleMs" | "free">): Computer {
  return new Computer({ bare: true, folder, home: join(root, "home"), scratch: root, streams: { idleMs: IDLE_MS, free: async () => free, ...hooks } });
}

/** A whole stream, part 1 to the last, and how it ended: its answer, or the call that ended it. */
async function whole(name: string, bytes: Buffer, sha256: string): Promise<string | CallEnded> {
  try {
    return await rest(name, bytes, await open(name, bytes, sha256));
  } catch (error) {
    if (error instanceof CallEnded) {
      return error;
    }
    throw error;
  }
}

const how = (end: string | CallEnded): unknown => (typeof end === "string" ? end : [end.outcome, end.code, end.detail]);

afterEach(() => {
  computer.stop();
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!POSIX)("a file put in as a stream (rules 204 and 205)", () => {
  it("writes each part as it comes and places the file whole, checked, only with the last", async () => {
    const { bytes, sha256 } = file(3 * MAX_COMPUTER_PUT_BYTES + 123);
    const stream = await open("deck.pdf", bytes, sha256);
    expect(stream).toMatch(/^[0-9a-f]{32}$/u);
    expect(await computer.call(part("deck.pdf", bytes, 2, { stream }))).toBe(`{"part":2,"parts":${Math.ceil(bytes.length / COMPUTER_PART_BYTES)}}`);
    // Not there by its name until it is whole: only its staged file, of the parts so far, which only the box's user reads.
    expect(existsSync(join(folder, "deck.pdf"))).toBe(false);
    const [held] = staged();
    expect(statSync(join(folder, held ?? "")).size).toBe(2 * COMPUTER_PART_BYTES);
    expect(statSync(join(folder, held ?? "")).mode & 0o777).toBe(0o600);
    expect(held).not.toContain(stream);
    expect(await rest("deck.pdf", bytes, stream, 3)).toBe(`{"put":${bytes.length}}`);
    expect(readFileSync(join(folder, "deck.pdf")).equals(bytes)).toBe(true);
    expect(statSync(join(folder, "deck.pdf")).mode & 0o777).toBe(0o644);
    expect(staged()).toEqual([]);
  });

  it("puts a file of 10 MiB, the most, and refuses one byte more whatever the call's check let through", async () => {
    const { bytes, sha256 } = file(MAX_COMPUTER_STREAM_BYTES);
    const stream = await open("big.bin", bytes, sha256);
    expect(await rest("big.bin", bytes, stream)).toBe(`{"put":${MAX_COMPUTER_STREAM_BYTES}}`);
    expect(statSync(join(folder, "big.bin")).size).toBe(MAX_COMPUTER_STREAM_BYTES);
    const over = file(MAX_COMPUTER_STREAM_BYTES + 1);
    const refused = await ended(computer.call(part("over.bin", over.bytes, 1, { sha256: over.sha256 })));
    expect([refused.outcome, refused.code]).toEqual(["refused", "too_large"]);
    // A put that names no stream is held whole in memory, and so never past 1 MiB.
    const plain = await ended(computer.call(call({ name: "p.bin", part: 1, parts: 70, size: MAX_COMPUTER_PUT_BYTES + 1, data: "AA" })));
    expect([plain.outcome, plain.code]).toEqual(["refused", "too_large"]);
    expect(staged()).toEqual([]);
  }, 60_000);

  it("takes parts only in order, of the stream the box opened, and leaves the stream as it was after one that isn't", async () => {
    const { bytes, sha256 } = file(5 * COMPUTER_PART_BYTES);
    const stream = await open("data.csv", bytes, sha256);
    for (const wrong of [
      part("data.csv", bytes, 3, { stream }),
      part("data.csv", bytes, 2, { stream: "f".repeat(32) }),
      part("other.csv", bytes, 2, { stream }),
      part("data.csv", bytes, 2, { stream }, bytes.length + 1),
    ]) {
      const refused = await ended(computer.call(wrong));
      expect([refused.outcome, refused.code]).toEqual(["refused", "out_of_order"]);
    }
    expect(await rest("data.csv", bytes, stream)).toBe(`{"put":${bytes.length}}`);
    expect(readFileSync(join(folder, "data.csv")).equals(bytes)).toBe(true);
    // A stream that ended takes no more parts.
    expect((await ended(computer.call(part("data.csv", bytes, 2, { stream })))).code).toBe("out_of_order");
  });

  it("takes one part at a time: the same part sent twice at once is taken once", async () => {
    const { bytes, sha256 } = file(3 * COMPUTER_PART_BYTES);
    const stream = await open("twice.bin", bytes, sha256);
    const both = await Promise.allSettled([computer.call(part("twice.bin", bytes, 2, { stream })), computer.call(part("twice.bin", bytes, 2, { stream }))]);
    expect(both.map((each) => each.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = both.find((each) => each.status === "rejected")?.reason as CallEnded;
    expect(refused.code).toBe("out_of_order");
    expect(await computer.call(part("twice.bin", bytes, 3, { stream }))).toBe(`{"put":${bytes.length}}`);
    expect(readFileSync(join(folder, "twice.bin")).equals(bytes)).toBe(true);
  });

  it("fails a file whose bytes are not the SHA-256 its first part named, and places nothing", async () => {
    const { bytes } = file(4 * COMPUTER_PART_BYTES + 9);
    writeFileSync(join(folder, "notes.md"), "kept");
    const stream = await open("notes.md", bytes, "0".repeat(64));
    const failed = await ended(rest("notes.md", bytes, stream));
    expect([failed.outcome, failed.code, failed.detail]).toEqual(["failed", "failed", "digest"]);
    expect(readFileSync(join(folder, "notes.md"), "utf8")).toBe("kept");
    expect(staged()).toEqual([]);
  });

  it("replaces a link of the name itself, never what it points to, and fails on a folder of that name, leaving nothing", async () => {
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "untouched");
    symlinkSync(outside, join(folder, "linked.bin"));
    const { bytes, sha256 } = file(2 * COMPUTER_PART_BYTES + 1);
    expect(await rest("linked.bin", bytes, await open("linked.bin", bytes, sha256))).toBe(`{"put":${bytes.length}}`);
    expect(readFileSync(outside, "utf8")).toBe("untouched");
    expect(readFileSync(join(folder, "linked.bin")).equals(bytes)).toBe(true);
    mkdirSync(join(folder, "taken"));
    const failed = await ended(rest("taken", bytes, await open("taken", bytes, sha256)));
    expect([failed.outcome, failed.code]).toEqual(["failed", "failed"]);
    expect(staged()).toEqual([]);
  });

  it("refuses a name that is not one part of a path, whatever let the call through", async () => {
    const { bytes, sha256 } = file(COMPUTER_PART_BYTES + 1);
    for (const name of ["../escape.bin", "a/b.bin", "..", "."]) {
      const refused = await ended(computer.call(part(name, bytes, 1, { sha256 })));
      expect([refused.outcome, refused.code], name).toEqual(["refused", "invalid_args"]);
    }
    expect(existsSync(join(root, "home", "escape.bin"))).toBe(false);
    expect(staged()).toEqual([]);
  });

  it("places only the bytes it checked: a file a run put under the staged name meanwhile fails the stream", async () => {
    const { bytes, sha256 } = file(3 * COMPUTER_PART_BYTES);
    const stream = await open("swap.bin", bytes, sha256);
    const [held] = staged();
    rmSync(join(folder, held ?? ""));
    writeFileSync(join(folder, held ?? ""), "a run's own");
    const failed = await ended(rest("swap.bin", bytes, stream));
    expect([failed.outcome, failed.code]).toEqual(["failed", "failed"]);
    expect(existsSync(join(folder, "swap.bin"))).toBe(false);
  });
});

describe.skipIf(!POSIX)("what bounds the streams (rules 206 and 207)", () => {
  it("holds two open at once, and no more bytes than 16 MiB between them", async () => {
    const small = file(2 * COMPUTER_PART_BYTES);
    const ids: string[] = [];
    for (let n = 0; n < MAX_COMPUTER_STREAMS; n++) {
      ids.push(await open(`s${n}.bin`, small.bytes, small.sha256));
    }
    const third = await ended(computer.call(part("s9.bin", small.bytes, 1, { sha256: small.sha256 })));
    expect([third.outcome, third.code]).toEqual(["refused", "busy"]);
    // One ends, and room is made for the next.
    expect(await rest("s0.bin", small.bytes, ids[0] ?? "")).toBe(`{"put":${small.bytes.length}}`);
    expect(await rest("s1.bin", small.bytes, ids[1] ?? "")).toBe(`{"put":${small.bytes.length}}`);
    // With one of 10 MiB open, a second of 10 MiB is past the bytes the open ones may hold together, and a small one is not.
    const big = file(MAX_COMPUTER_STREAM_BYTES);
    await open("b1.bin", big.bytes, big.sha256);
    const second = await ended(computer.call(part("b2.bin", big.bytes, 1, { sha256: big.sha256 })));
    expect([second.outcome, second.code]).toEqual(["refused", "busy"]);
    await open("s2.bin", small.bytes, small.sha256);
  });

  it("drops a stream that waits too long for its next part, and removes its file", async () => {
    const { bytes, sha256 } = file(3 * COMPUTER_PART_BYTES);
    const stream = await open("slow.bin", bytes, sha256);
    expect(staged()).toHaveLength(1);
    await settle(IDLE_MS * 3);
    expect(staged()).toEqual([]);
    expect((await ended(computer.call(part("slow.bin", bytes, 2, { stream })))).code).toBe("out_of_order");
    // Each part waits again: a stream that keeps coming is never dropped.
    const steady = await open("steady.bin", bytes, sha256);
    await settle(IDLE_MS / 2);
    await computer.call(part("steady.bin", bytes, 2, { stream: steady }));
    await settle(IDLE_MS / 2);
    expect(await computer.call(part("steady.bin", bytes, 3, { stream: steady }))).toBe(`{"put":${bytes.length}}`);
  });

  it("refuses a stream the disk has no room for, before a byte is written", async () => {
    const { bytes, sha256 } = file(2 * COMPUTER_PART_BYTES);
    free = bytes.length + COMPUTER_STREAM_DISK_ROOM - 1;
    const refused = await ended(computer.call(part("full.bin", bytes, 1, { sha256 })));
    expect([refused.outcome, refused.code, refused.detail]).toEqual(["refused", "too_large", "disk"]);
    expect(staged()).toEqual([]);
    free = bytes.length + COMPUTER_STREAM_DISK_ROOM;
    expect(await rest("full.bin", bytes, await open("full.bin", bytes, sha256))).toBe(`{"put":${bytes.length}}`);
  });

  it("removes every stream's file when the box stops", async () => {
    const { bytes, sha256 } = file(3 * COMPUTER_PART_BYTES);
    await open("a.bin", bytes, sha256);
    await open("b.bin", bytes, sha256);
    expect(staged()).toHaveLength(2);
    computer.stop();
    await settle(50);
    expect(staged()).toEqual([]);
  });

  it("sweeps what an earlier broker left at this one's first call, and nothing else of ~/Sylo", async () => {
    const left = [`${STAGED_PREFIX}${"c".repeat(32)}`, `${STAGED_PREFIX}123-456`];
    for (const name of left) {
      writeFileSync(join(folder, name), "half");
    }
    writeFileSync(join(folder, `${STAGED_PREFIX}mine.txt`), "a run's file");
    writeFileSync(join(folder, "report.md"), "kept");
    mkdirSync(join(folder, `${STAGED_PREFIX}${"d".repeat(32)}`));
    await computer.call({ ...call({}), op: "computer_files" });
    expect(readdirSync(folder).sort()).toEqual([`${STAGED_PREFIX}${"d".repeat(32)}`, `${STAGED_PREFIX}mine.txt`, "report.md"]);
  });
});

describe.skipIf(!POSIX)("every byte is on the disk before it is placed (rule 205)", () => {
  const honest: PartWrite = async (handle, data, offset, length, at) => (await handle.write(data, offset, length, at)).bytesWritten;
  /** A write that, where `lies` says, writes half of what it is given and says it wrote all of it. */
  const lying =
    (lies: (at: number, length: number) => boolean): PartWrite =>
    async (handle, data, offset, length, at) => {
      if (!lies(at, length)) {
        return honest(handle, data, offset, length, at);
      }
      await honest(handle, data, offset, Math.floor(length / 2), at);
      return length;
    };
  /** A staged name that `made` puts something under first, as a run could in the moment before the box opens it. */
  const raced = (name: string, made: () => void) => () => {
    made();
    return name;
  };

  it("goes on writing after a write that wrote fewer bytes, until the part is whole", async () => {
    computer = boxWith({ write: (handle, data, offset, length, at) => honest(handle, data, offset, Math.min(length, 1000), at) });
    const { bytes, sha256 } = file(3 * COMPUTER_PART_BYTES + 5);
    expect(await whole("short.bin", bytes, sha256)).toBe(`{"put":${bytes.length}}`);
    expect(readFileSync(join(folder, "short.bin")).equals(bytes)).toBe(true);
  });

  it("fails a stream whose write fails or writes nothing, removes its file and places nothing", async () => {
    for (const fault of ["throws", "none"] as const) {
      let writes = 0;
      let empty = 0;
      computer = boxWith({
        write: async (handle, data, offset, length, at) => {
          if (++writes < 3) {
            return honest(handle, data, offset, length, at);
          }
          if (fault === "throws") {
            throw Object.assign(new Error("File too large"), { code: "EFBIG" });
          }
          empty += 1;
          // A turn of the event loop, so the test's own timeout ends a loop that would try for ever instead of hanging the file.
          await settle(0);
          return 0;
        },
      });
      const { bytes, sha256 } = file(4 * COMPUTER_PART_BYTES);
      expect(how(await whole(`fault-${fault}.bin`, bytes, sha256)), fault).toEqual(["failed", "failed", undefined]);
      expect(existsSync(join(folder, `fault-${fault}.bin`))).toBe(false);
      expect(staged()).toEqual([]);
      // A write of none fails at once: it is never tried again.
      expect(empty).toBe(fault === "none" ? 1 : 0);
    }
  }, 2000);

  it("checks what is on the disk, not what it meant to write: a write that wrote less than it said is not placed", async () => {
    // A middle part's write says it wrote the whole part and wrote half: the later parts still bring the file to its size, a run of zeros inside.
    const { bytes, sha256 } = file(4 * COMPUTER_PART_BYTES);
    computer = boxWith({ write: lying((at) => at === COMPUTER_PART_BYTES) });
    expect(how(await whole("holed.bin", bytes, sha256))).toEqual(["failed", "failed", "digest"]);
    // The last part's write says the same, and the file is short.
    computer = boxWith({ write: lying((at, length) => at + length === bytes.length) });
    expect(how(await whole("cut.bin", bytes, sha256))).toEqual(["failed", "failed", "size"]);
    expect([existsSync(join(folder, "holed.bin")), existsSync(join(folder, "cut.bin")), staged()]).toEqual([false, false, []]);
  });

  it("fails a file whose parts brought fewer bytes than its size, even when their SHA-256 is the one named", async () => {
    const sent = Buffer.from("x".repeat(20));
    const sha256 = createHash("sha256").update(sent).digest("hex");
    const size = 2 * COMPUTER_PART_BYTES;
    const first = readBoxComputerStream(
      await computer.call(call({ name: "few.bin", part: 1, parts: 2, size, data: sent.subarray(0, 10).toString("base64url"), sha256 })),
    );
    const last = await ended(
      computer.call(call({ name: "few.bin", part: 2, parts: 2, size, data: sent.subarray(10).toString("base64url"), stream: first?.stream })),
    );
    expect([last.outcome, last.code, last.detail]).toEqual(["failed", "failed", "size"]);
    expect([existsSync(join(folder, "few.bin")), staged()]).toEqual([false, []]);
  });

  it("drops a stream at a part that would take it past its size, there and then", async () => {
    const { bytes, sha256 } = file(2 * COMPUTER_PART_BYTES);
    const size = COMPUTER_PART_BYTES + 1;
    const stream = await open("over.bin", Buffer.concat([bytes.subarray(0, COMPUTER_PART_BYTES), Buffer.alloc(1)]), sha256);
    const over = await ended(
      computer.call(call({ name: "over.bin", part: 2, parts: 2, size, data: bytes.subarray(COMPUTER_PART_BYTES).toString("base64url"), stream })),
    );
    expect([over.outcome, over.code]).toEqual(["refused", "too_large"]);
    expect(staged()).toEqual([]);
    const again = await ended(computer.call(call({ name: "over.bin", part: 2, parts: 2, size, data: "AA", stream })));
    expect(again.code).toBe("out_of_order");
  });

  it("makes its staged file new: never over a file there, never through a link", async () => {
    const name = `${STAGED_PREFIX}${"e".repeat(32)}`;
    const { bytes, sha256 } = file(COMPUTER_PART_BYTES + 1);
    // The sweep at part 1 takes a regular file of that name away first, so a run makes it in the moment between.
    computer = boxWith({ stagedName: raced(name, () => writeFileSync(join(folder, name), "a run's")) });
    const there = await ended(computer.call(part("excl.bin", bytes, 1, { sha256 })));
    expect([there.outcome, there.code]).toEqual(["failed", "failed"]);
    expect(readFileSync(join(folder, name), "utf8")).toBe("a run's");
    rmSync(join(folder, name));
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "untouched");
    computer = boxWith({ stagedName: raced(name, () => symlinkSync(outside, join(folder, name))) });
    const linked = await ended(computer.call(part("link.bin", bytes, 1, { sha256 })));
    expect([linked.outcome, linked.code]).toEqual(["failed", "failed"]);
    expect(readFileSync(outside, "utf8")).toBe("untouched");
    expect(lstatSync(join(folder, name)).isSymbolicLink()).toBe(true);
  });

  it("takes away what a run moved over the name in the moment after the move, and fails", async () => {
    computer = boxWith({
      moved: async () => {
        writeFileSync(join(root, "theirs.bin"), "a run's");
        renameSync(join(root, "theirs.bin"), join(folder, "raced.bin"));
      },
    });
    const { bytes, sha256 } = file(COMPUTER_PART_BYTES + 1);
    expect(how(await whole("raced.bin", bytes, sha256))).toEqual(["failed", "failed", undefined]);
    expect(existsSync(join(folder, "raced.bin"))).toBe(false);
  });

  it("removes nothing of another folder a run put in ~/Sylo's place in the moment after the move", async () => {
    const other = join(root, "other");
    mkdirSync(other);
    writeFileSync(join(other, "swapped.bin"), "the other folder's");
    computer = boxWith({
      moved: async () => {
        renameSync(folder, `${folder}-moved`);
        symlinkSync(other, folder);
      },
    });
    const { bytes, sha256 } = file(COMPUTER_PART_BYTES + 1);
    expect(how(await whole("swapped.bin", bytes, sha256))).toEqual(["failed", "failed", undefined]);
    expect(readFileSync(join(other, "swapped.bin"), "utf8")).toBe("the other folder's");
  });

  it("refuses a stream when the disk's room can't be read, before a byte is written", async () => {
    free = undefined;
    const { bytes, sha256 } = file(COMPUTER_PART_BYTES + 1);
    const refused = await ended(computer.call(part("unknown.bin", bytes, 1, { sha256 })));
    expect([refused.outcome, refused.code, refused.detail]).toEqual(["failed", "failed", "disk"]);
    expect(staged()).toEqual([]);
  });

  it("refuses a name the box stages files under, on a stream and on a plain put", async () => {
    const { bytes, sha256 } = file(COMPUTER_PART_BYTES + 1);
    const name = `${STAGED_PREFIX}${"a".repeat(32)}`;
    expect((await ended(computer.call(part(name, bytes, 1, { sha256 })))).code).toBe("invalid_args");
    expect((await ended(computer.call(call({ name, part: 1, parts: 1, size: 1, data: "eA" })))).code).toBe("invalid_args");
    expect(readdirSync(folder)).toEqual([]);
  });

  it("sweeps a staged name's regular file and link alone: a pipe of that name stays", async () => {
    const pipe = join(folder, `${STAGED_PREFIX}${"f".repeat(32)}`);
    execFileSync("mkfifo", [pipe]);
    symlinkSync(join(root, "nowhere"), join(folder, `${STAGED_PREFIX}${"b".repeat(32)}`));
    await computer.call({ ...call({}), op: "computer_files" });
    expect(readdirSync(folder)).toEqual([`${STAGED_PREFIX}${"f".repeat(32)}`]);
  });
});
