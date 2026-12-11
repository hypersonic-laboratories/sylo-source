// The end of an upload: a close or an idle timer never deletes the pieces of a record being written, and a record that fails to write takes its blobs with it.
import { createHash } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { FilePutFrame } from "@sylo/protocol/client/files";
import { describe, expect, it } from "vitest";
import type { LiveIntent } from "../sylo-keys.ts";
import { UploadDesk, type UploadDone, type UploadHost } from "./uploads.ts";

const socket = {} as WebSocket;

function setup(keepWith: (done: UploadDone, release: () => void) => Promise<{ ok: true; id: string; name: string } | { ok: false; code: "unavailable" }>) {
  const dropped: string[][] = [];
  const stored: string[] = [];
  const host: UploadHost = {
    bigFiles: () => false,
    now: () => Date.now(),
    intent: async () => ({}) as LiveIntent,
    room: async () => "ok",
    folderOk: () => "ok",
    putBlob: async (_intent, id) => {
      stored.push(id);
      return "ok";
    },
    dropBlobs: async (_intent, ids) => {
      dropped.push([...ids]);
    },
    keep: (_intent, done) => keepWith(done, () => undefined),
    keepLocked: async () => ({ ok: false, code: "unavailable" }),
    sendTo: () => undefined,
    log: () => undefined,
    failed: () => undefined,
    idleMs: 20,
  };
  return { desk: new UploadDesk(host), dropped, stored };
}

function frame(text: string, name: string): FilePutFrame {
  const bytes = new TextEncoder().encode(text);
  return {
    type: "file_put",
    opId: "o1",
    part: 1,
    parts: 1,
    data: encodeBase64url(bytes),
    total: bytes.length,
    sha256: encodeBase64url(new Uint8Array(createHash("sha256").update(bytes).digest())),
    name,
  } as FilePutFrame;
}

describe("upload end", () => {
  it("upload.commit-vs-close: a socket closing and an idle timer while the record is written delete no piece", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started: () => void = () => undefined;
    const begun = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { desk, dropped } = setup(async () => {
      started();
      await gate;
      return { ok: true, id: "f1", name: "a.bin" };
    });
    const putting = desk.put(socket, frame("hello", "a.bin"));
    await begun;
    await desk.closed(socket);
    await new Promise((resolve) => setTimeout(resolve, 60));
    release();
    await putting;
    expect(dropped).toEqual([]);
  });

  it("upload.keep-fails: a record that fails to write deletes the pieces and the words blob", async () => {
    const { desk, dropped, stored } = setup(async () => ({ ok: false, code: "unavailable" }));
    await desk.put(socket, frame("some plain words in a text file", "a.txt"));
    const gone = dropped.flat();
    expect(stored.length).toBe(2);
    expect([...gone].sort()).toEqual([...stored].sort());
  });

  it("upload.keep-throws: a record write that throws deletes the pieces and the words blob", async () => {
    const { desk, dropped, stored } = setup(async () => {
      throw new Error("down");
    });
    await desk.put(socket, frame("some plain words in a text file", "a.txt"));
    expect([...dropped.flat()].sort()).toEqual([...stored].sort());
  });
});
