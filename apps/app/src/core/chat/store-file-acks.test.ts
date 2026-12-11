// A big file's upload is paced by `file_put_ack` (capability `drive_big_files`): the store must hand each ack to the sender that waits for it, or the upload stalls at its first window.

import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fileUpload } from "../files/files.ts";
import type { SocketLike } from "./connection.ts";
import { ChatStore } from "./store.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const MIB = 1_048_576;

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
  }

  close(): void {
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["drive_big_files", "drive_folders"]) }) });
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a big file's acks through the store", () => {
  it("an upload that sent its first window goes on when the ack for a piece comes", async () => {
    const sockets: FakeSocket[] = [];
    let next = 0;
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      newId: () => `id-${++next}`,
      random: () => 0.5,
      now: () => AT,
    });
    store.start();
    await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    socket.receive(
      { type: "welcome", minor: CAPS_MINOR, serverMinor: CAPS_MINOR, latestSeq: 0, caps: ["drive_big_files", "drive_folders"] },
      { type: "presence", state: "idle", since: AT },
      { type: "profile", name: "Pip", character: "hedgehog", at: AT },
      { type: "pong" },
    );
    expect(store.takesBigFiles).toBe(true);
    const bytes = new Uint8Array(6 * MIB);
    const upload = fileUpload(
      store,
      { name: "big.bin", size: bytes.length, read: () => Promise.reject(new Error("whole")), slice: async (from, to) => bytes.slice(from, to) },
      { folder: null },
    );
    const puts = () => socket.sent.filter((frame) => frame.type === "file_put");
    await vi.waitFor(() => expect(puts()).toHaveLength(64));
    await vi.advanceTimersByTimeAsync(1000);
    expect(puts()).toHaveLength(64);
    const opId = (puts()[0] as { opId: string }).opId;
    socket.receive({ type: "file_put_ack", opId, stored: MIB });
    await vi.waitFor(() => expect(puts()).toHaveLength(80));
    upload.catch(() => undefined);
  });
});
