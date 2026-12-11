// A blob's spool file (answers.ts): one owner for the file's lifetime. It is removed only after every reader of it has closed, and every
// stream on it has its error handled, so a reader that has not yet opened its file when the request is answered can never fail uncaught.
import { stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, expect, it } from "vitest";
import { readBody, type Spool } from "./answers.ts";

async function spoolOf(bytes: Uint8Array): Promise<Spool> {
  const incoming = Object.assign(Readable.from([Buffer.from(bytes)]), { headers: { "content-length": String(bytes.length) } }) as unknown as IncomingMessage;
  const body = await readBody(incoming, 1 << 20, "spool");
  if (body === "too_large" || body.spool === undefined) {
    throw new Error("expected a spool");
  }
  return body.spool;
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

describe("a spooled upload's file", () => {
  it("is read back whole, as often as asked, until it is discarded", async () => {
    const spool = await spoolOf(new Uint8Array([1, 2, 3, 4]));
    for (let again = 0; again < 2; again++) {
      const chunks: Buffer[] = [];
      for await (const chunk of spool.stream()) {
        chunks.push(chunk as Buffer);
      }
      expect([...Buffer.concat(chunks)]).toEqual([1, 2, 3, 4]);
    }
    await spool.discard();
  });

  it("is removed only after every reader has closed, one that has not yet opened its file included", async () => {
    const spool = await spoolOf(new Uint8Array(1024).fill(7));
    // A store that gives up on an upload, as one answering 409 does, leaves its reader unread, and the request is answered at once.
    const unread = spool.stream() as ReturnType<typeof import("node:fs").createReadStream>;
    const reading = spool.stream() as typeof unread;
    reading.once("data", () => undefined);
    const path = String(unread.path);
    expect(await exists(path)).toBe(true);
    await spool.discard();
    expect(unread.closed).toBe(true);
    expect(reading.closed).toBe(true);
    expect(await exists(path)).toBe(false);
  });

  it("gives every stream an error handler: one that fails with nobody reading it is no uncaught exception", async () => {
    const spool = await spoolOf(new Uint8Array(16));
    const reader = spool.stream();
    // A store that destroyed its body and walked away, or a file that is gone as the reader opens it, fails the reader with no consumer.
    expect(reader.listenerCount("error")).toBeGreaterThan(0);
    expect(() => reader.emit("error", Object.assign(new Error("no such file"), { code: "ENOENT" }))).not.toThrow();
    // A consumer of it still sees the failure, through its own read.
    const second = spool.stream();
    await expect(pipeline(second, new Writable({ write: (_chunk, _encoding, done) => done(new Error("sink failed")) }))).rejects.toThrow("sink failed");
    await spool.discard();
  });

  it("refuses a read after it is discarded, and may be discarded again", async () => {
    const spool = await spoolOf(new Uint8Array(8));
    await spool.discard();
    await spool.discard();
    expect(() => spool.stream()).toThrow(/discarded/);
  });
});
