// A file for a session goes to a computer that lists the data kind `attach_put` as one channel and at most two binary parts (change `host-attach-put`): the send finds it held, a file the
// computer lost is staged again once under the same send, a busy computer is handed the file by parts, and a computer without the kind keeps the parts path.
import { receiveDataPart } from "@sylo/protocol/client/codec";
import { hostDataOpenFrameSchema, MAX_DATA_PART_BYTES } from "@sylo/protocol/data-plane";
import { FILE_PART_BYTES } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import type { RemoteAttachments } from "./remote.ts";
import { CODE_SESSION_ATTACH_OP } from "./remote-fake-host.ts";
import { RemoteStream, type RemoteStreamDeps } from "./remote-stream.ts";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const make = (length: number, seed: number): Uint8Array => Uint8Array.from({ length }, (_, at) => (at * 13 + seed + (at >> 8)) & 255);
const big = make(MAX_DATA_PART_BYTES + 5000, 1);
const small = make(FILE_PART_BYTES * 2 + 3, 2);
const kept: Record<string, Uint8Array> = { big, small };
const attachments = (): RemoteAttachments => ({
  parts: async (id) => {
    const main = kept[id];
    return main === undefined ? undefined : { ref: { kind: "file", mime: "application/pdf", name: `${id}.pdf` }, main };
  },
});
const sessions = [{ session: SESSION, folder: FOLDER, first: "Tidy", state: "waiting" as const, minutes: 3 }];
type Rig = Awaited<ReturnType<typeof rig>>;
const stage = (r: Rig, attach: string) =>
  r.ask({ type: "remote_attach_stage", requestId: `rq-put-${attach}`, hostId: HOST, session: SESSION, folder: FOLDER, attach } as never);
const send = (r: Rig, ids: readonly string[], requestId = "rq-put-send") =>
  r.ask({ type: "remote_send", requestId, hostId: HOST, session: SESSION, text: "Look.", attachments: [...ids] } as never);
const attachCalls = (r: Rig) => r.fake.calls.filter((call) => call.op === CODE_SESSION_ATTACH_OP);
const typed = (r: Rig) => r.fake.calls.filter((call) => call.op === "code_session_type");
const heldKey = `session:${SESSION}\u0000big`;

describe("a file sent as one attach_put channel", () => {
  it("a stage opens one channel with at most two parts, and the send hands over nothing more", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true, attachPut: {} });
    expect(await stage(r, "big")).toMatchObject({ outcome: "ok" });
    expect(r.fake.puts).toHaveLength(1);
    expect(r.fake.puts[0]).toMatchObject({
      open: { session: SESSION, folder: FOLDER, attach: "big", what: "pdf", name: "big.pdf", total: big.length },
      parts: [MAX_DATA_PART_BYTES, 5000],
    });
    expect(attachCalls(r)).toHaveLength(0);
    expect(r.fake.held.has(heldKey)).toBe(true);
    expect(await send(r, ["big"])).toMatchObject({ outcome: "ok" });
    expect(r.fake.puts).toHaveLength(1);
    expect(attachCalls(r)).toHaveLength(0);
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([big]);
  });

  it("a send that nothing staged hands the file over as one channel too, one part when it fits", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true, attachPut: {} });
    expect(await send(r, ["small"])).toMatchObject({ outcome: "ok" });
    expect(r.fake.puts.map((each) => each.parts)).toEqual([[small.length]]);
    expect(attachCalls(r)).toHaveLength(0);
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([small]);
  });

  it("a computer that lost the file answers not_found attach: it is staged again once and the device sees ok", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true, attachPut: {} });
    await stage(r, "big");
    r.fake.held.delete(heldKey);
    expect(await send(r, ["big"])).toMatchObject({ outcome: "ok" });
    expect(r.fake.puts).toHaveLength(2);
    expect(typed(r)).toHaveLength(2);
    expect(r.fake.sessionSentWith).toHaveLength(1);
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([big]);
  });

  it("a computer that keeps losing it is asked again once, not for ever", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true, attachPut: {} });
    const put = r.fake.put.bind(r.fake);
    r.fake.put = (open, parts) => {
      const answer = put(open, parts);
      r.fake.held.delete(`session:${open.session}\u0000${open.attach}`);
      return answer;
    };
    expect(await send(r, ["big"])).toMatchObject({ outcome: "refused" });
    expect(r.fake.puts).toHaveLength(2);
    expect(typed(r)).toHaveLength(2);
  });

  it("a busy computer is handed the file by the older parts, and the send works", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true, attachPut: { refuse: "busy" } });
    expect(await stage(r, "small")).toMatchObject({ outcome: "ok" });
    expect(r.fake.puts).toHaveLength(1);
    expect(attachCalls(r).length).toBeGreaterThan(0);
    expect(await send(r, ["small"])).toMatchObject({ outcome: "ok" });
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([small]);
  });

  it("another refusal is the answer of the file, as a part's refusal is", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true, attachPut: { refuse: "outside_folders" } });
    expect(await stage(r, "small")).toMatchObject({ outcome: "refused", code: "outside_folders" });
    expect(attachCalls(r)).toHaveLength(0);
  });

  it("a computer that never answers fails the file and sends no words", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true, attachPut: { silent: true } });
    expect(await send(r, ["small"])).toMatchObject({ outcome: "failed" });
    expect(typed(r)).toHaveLength(0);
  });

  it("a computer without the kind keeps the window path", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true });
    expect(await stage(r, "small")).toMatchObject({ outcome: "ok" });
    expect(r.fake.puts).toHaveLength(0);
    expect(attachCalls(r).length).toBeGreaterThan(0);
    expect(await send(r, ["small"])).toMatchObject({ outcome: "ok" });
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([small]);
  });
});

describe("the data plane's attach_put channel", () => {
  const SessionId = "0a1b2c3d-0000-4000-8000-000000000001";
  const open = { session: SessionId, folder: FOLDER, attach: "pic", what: "image", name: "pic.png" } as const;
  const build = (options: { binary?: boolean; wait?: number } = {}) => {
    const texts: Record<string, unknown>[] = [];
    const binary: Uint8Array[] = [];
    const deps = {
      now: () => 1_000,
      clients: () => [],
      channelsOf: () => [],
      setChannels: () => true,
      admit: () => undefined,
      mayReadPaths: () => true,
      hostKinds: () => ["attach_put"],
      sendHost: (_hostId: string, text: string) => {
        texts.push(JSON.parse(text) as Record<string, unknown>);
        return true;
      },
      ...(options.binary === false
        ? {}
        : {
            sendHostBinary: (_hostId: string, bytes: Uint8Array) => {
              binary.push(bytes);
              return true;
            },
          }),
      sealer: () => undefined,
      kv: { get: () => undefined, put: () => undefined },
      log: () => undefined,
      ...(options.wait === undefined ? {} : { putWaitMs: options.wait }),
    } as unknown as RemoteStreamDeps;
    return { stream: new RemoteStream(deps), texts, binary };
  };

  it("opens, waits for the checks, sends the parts with the header, and ends on the host's end", async () => {
    const { stream, texts, binary } = build();
    const bytes = make(MAX_DATA_PART_BYTES * 2 - 10, 3);
    const done = stream.put(HOST, open, bytes);
    expect(texts).toHaveLength(1);
    const first = texts[0] as { chan: number };
    const { v: _v, ...frame } = first as Record<string, unknown>;
    expect(hostDataOpenFrameSchema.safeParse(frame).success).toBe(true);
    expect(first).toMatchObject({ kind: "attach_put", credit: 0, total: bytes.length, ...open });
    expect(binary).toHaveLength(0);
    stream.host(HOST, { type: "data_ok", chan: first.chan });
    expect(binary).toHaveLength(2);
    const got = binary.map((each) =>
      receiveDataPart(
        "open",
        each.buffer.slice(each.byteOffset, each.byteOffset + each.byteLength) as ArrayBuffer,
        { role: "server", caps: new Set(["data_plane"]), minor: 999 } as never,
      ),
    );
    const parts = got.map((each) => (each.ok ? each.part : undefined));
    expect(parts.map((each) => [each?.chan, each?.part, each?.last, each?.bytes.length])).toEqual([
      [first.chan, 1, false, MAX_DATA_PART_BYTES],
      [first.chan, 2, true, MAX_DATA_PART_BYTES - 10],
    ]);
    stream.host(HOST, { type: "data_end", chan: first.chan });
    expect(await done).toEqual({ outcome: "done" });
  });

  it("a refusal ends it with the code and sends no bytes", async () => {
    const { stream, texts, binary } = build();
    const done = stream.put(HOST, open, make(10, 1));
    stream.host(HOST, { type: "data_refused", chan: (texts[0] as { chan: number }).chan, code: "busy" });
    expect(await done).toEqual({ outcome: "refused", code: "busy" });
    expect(binary).toHaveLength(0);
  });

  it("a host that says nothing is let go after the wait, and told to close the channel", async () => {
    const { stream, texts } = build({ wait: 20 });
    expect(await stream.put(HOST, open, make(10, 1))).toEqual({ outcome: "timeout" });
    expect(texts.at(-1)).toMatchObject({ type: "data_close" });
  });

  it("the host's link lost ends it offline, and a link with no binary path never opens", async () => {
    const { stream } = build();
    const lost = stream.put(HOST, open, make(10, 1));
    stream.hostLost(HOST);
    expect(await lost).toEqual({ outcome: "offline" });
    const plain = build({ binary: false });
    expect(await plain.stream.put(HOST, open, make(10, 1))).toEqual({ outcome: "offline" });
  });
});
