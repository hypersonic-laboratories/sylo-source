// The thumbnail tap: it sends the frames on the open socket, answers a put and a read from the frames that come back, and lets every frame through.
import { describe, expect, it } from "vitest";

import type { SocketLike } from "./connection.ts";
import { createThumbTap } from "./thumb-wire.ts";

function rawSocket() {
  const sent: string[] = [];
  const socket: SocketLike = {
    readyState: 1,
    protocol: "sylo",
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send: (data) => void sent.push(data),
    close: () => undefined,
  };
  return { socket, sent };
}

const FILE = "f000000000000000000001";
const OTHER = "f000000000000000000002";

describe("the thumbnail tap", () => {
  it("sends a put and resolves it from its result, passing the frame on", async () => {
    const { socket, sent } = rawSocket();
    const tap = createThumbTap(() => 162, { wait: 1_000 });
    const made = tap.wrap(() => socket)("wss://x", []);
    const passed: unknown[] = [];
    made.onmessage = (event) => void passed.push(event.data);
    const put = tap.wire.put({ item: { kind: "file", id: FILE }, of: "h1", r: 2, w: 48, h: 32, mime: "image/jpeg", data: "_9j_4AAQ" });
    const frame = JSON.parse(sent[0] ?? "{}") as { type: string; opId: string; of: string };
    expect(frame).toMatchObject({ type: "library_thumb_put", of: "h1" });
    const result = JSON.stringify({ v: 1, type: "library_thumb_result", opId: frame.opId, outcome: "refused", code: "stale" });
    socket.onmessage?.({ data: result });
    expect(await put).toBe("stale");
    expect(passed).toEqual([result]);
  });

  it("sends a video's length in a put only to a Sylo that said drive_media, and puts the thumbnail without it for one that did not", () => {
    const body = { item: { kind: "file" as const, id: FILE }, of: "h1", r: 2, w: 48, h: 32, mime: "image/jpeg" as const, data: "_9j_4AAQ", ms: 42_000 };
    for (const [media, has] of [
      [true, true],
      [false, false],
    ] as const) {
      const { socket, sent } = rawSocket();
      const tap = createThumbTap(() => 162, { wait: 1_000, media: () => media });
      tap.wrap(() => socket)("wss://x", []).onmessage = () => undefined;
      void tap.wire.put(body);
      const frame = JSON.parse(sent[0] ?? "{}") as Record<string, unknown>;
      expect(frame.type).toBe("library_thumb_put");
      expect(frame.ms === 42_000, `media ${media}`).toBe(has);
    }
  });

  it("answers a read per item, in the order asked, whichever order the answers come", async () => {
    const { socket, sent } = rawSocket();
    const tap = createThumbTap(() => 162, { wait: 1_000 });
    const made = tap.wrap(() => socket)("wss://x", []);
    made.onmessage = () => undefined;
    const read = tap.wire.get([
      { kind: "file", id: FILE },
      { kind: "file", id: OTHER },
    ]);
    const frame = JSON.parse(sent[0] ?? "{}") as { type: string; requestId: string };
    expect(frame.type).toBe("library_thumbs_get");
    socket.onmessage?.({ data: JSON.stringify({ v: 1, type: "library_thumb", requestId: frame.requestId, item: { kind: "file", id: OTHER }, code: "none" }) });
    socket.onmessage?.({
      data: JSON.stringify({
        v: 1,
        type: "library_thumb",
        requestId: frame.requestId,
        item: { kind: "file", id: FILE },
        of: "h1",
        r: 2,
        mime: "image/jpeg",
        data: "_9j_4AAQ",
      }),
    });
    expect(await read).toEqual([{ of: "h1", r: 2, mime: "image/jpeg", data: "_9j_4AAQ" }, { code: "none" }]);
  });

  it("takes nothing below the minor that brought thumbnails, or on a closed socket", async () => {
    const { socket, sent } = rawSocket();
    const old = createThumbTap(() => 161, { wait: 1_000 });
    old.wrap(() => socket)("wss://x", []);
    expect(old.wire.takes()).toBe(false);
    expect(await old.wire.get([{ kind: "file", id: FILE }])).toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it("gives up on a read nobody answers", async () => {
    const { socket } = rawSocket();
    const tap = createThumbTap(() => 162, { wait: 20 });
    tap.wrap(() => socket)("wss://x", []);
    expect(await tap.wire.get([{ kind: "file", id: FILE }])).toBeUndefined();
  });

  it("sends no put from a browser companion, which does not write, and settles at once", async () => {
    const { socket, sent } = rawSocket();
    const tap = createThumbTap(() => 162, { companion: true, wait: 1_000 });
    tap.wrap(() => socket)("wss://x", []);
    expect(tap.wire.takes()).toBe(true);
    expect(tap.wire.canPut()).toBe(false);
    expect(await tap.wire.put({ item: { kind: "file", id: FILE }, of: "h1", r: 2, w: 48, h: 32, mime: "image/jpeg", data: "_9j_4AAQ" })).toBe("unwritable");
    expect(sent).toHaveLength(0);
    // it still reads
    void tap.wire.get([{ kind: "file", id: FILE }]);
    expect(sent).toHaveLength(1);
  });

  it("settles a put the server refused device_required and sends no other put on the connection", async () => {
    const { socket, sent } = rawSocket();
    const tap = createThumbTap(() => 162, { wait: 1_000 });
    const made = tap.wrap(() => socket)("wss://x", []);
    made.onmessage = () => undefined;
    const body = { item: { kind: "file" as const, id: FILE }, of: "h1", r: 2, w: 48, h: 32, mime: "image/jpeg" as const, data: "_9j_4AAQ" };
    const first = tap.wire.put(body);
    socket.onmessage?.({ data: JSON.stringify({ v: 1, type: "error", code: "device_required", version: "1.162" }) });
    expect(await first).toBe("unwritable");
    expect(tap.wire.canPut()).toBe(false);
    expect(await tap.wire.put(body)).toBe("unwritable");
    expect(sent).toHaveLength(1);
  });
});
