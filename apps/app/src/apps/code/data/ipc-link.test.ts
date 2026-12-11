// The IPC link against a stand-in for Tauri's `invoke` and channel: it attaches with the session's token, speaks the host's own frames, puts the computer's id on listed
// sessions, gives credit back as frames are taken, and tells the transport once when the path fails.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { createIpcLink, IPC_CHAN_BASE } from "./ipc-link";
import { createTransport, type StreamLink } from "./transport";
import { encodePart } from "./wire";

type Call = { command: string; args: Record<string, unknown> };

function rig(answer: (call: Call) => unknown = () => ({ ok: true })) {
  const calls: Call[] = [];
  let deliver: (payload: unknown) => void = () => undefined;
  Reflect.set(globalThis, "__TAURI_INTERNALS__", {
    transformCallback: (cb: (p: unknown) => void) => {
      deliver = cb;
      return 7;
    },
  });
  const invoke = async (command: string, args: Record<string, unknown>) => {
    const call = { command, args: args as Record<string, unknown> };
    calls.push(call);
    return command === "code_local_attach" ? { ok: true, hostId: "mine" } : answer(call);
  };
  const link = createIpcLink({ invoke: () => invoke, token: () => async () => "the-token" });
  let index = 0;
  return {
    link,
    calls,
    push: (message: unknown) => deliver({ message, index: index++ }),
    end: () => deliver({ end: true, index: index++ }),
    data: () => calls.filter((c) => c.command === "code_local_data").map((c) => JSON.parse(c.args.frame as string)),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__"));

describe("the IPC link", () => {
  it("attaches with the session's token and the channel, and is ready with the computer's id", async () => {
    const { link, calls } = rig();
    await settle();
    expect(calls[0]?.command).toBe("code_local_attach");
    expect(calls[0]?.args.token).toBe("the-token");
    expect(JSON.stringify(calls[0]?.args.channel)).toBe('"__CHANNEL__:7"');
    expect(link.ready()).toBe(true);
    expect(link.hostId()).toBe("mine");
  });

  it("opens in the host's words: the kind without `remote_`, `since` for `have`, no computer id, and a credit", async () => {
    const { link, data } = rig();
    await settle();
    expect(link.send({ type: "data_open", chan: 2 ** 30, kind: "remote_session", hostId: "mine", session: "a", have: { epoch: 1, seq: 4 }, credit: 1 })).toBe(
      true,
    );
    expect(link.send({ type: "data_open", chan: 2 ** 30 + 1, kind: "remote_list", hostId: "mine", credit: 1 })).toBe(true);
    expect(link.send({ type: "host_call", chan: 1 })).toBe(false);
    await settle();
    expect(data()[0]).toMatchObject({ v: 1, type: "data_open", kind: "session", session: "a", since: { epoch: 1, seq: 4 } });
    expect(data()[0]).not.toHaveProperty("hostId");
    expect(data()[0]).not.toHaveProperty("have");
    expect(data()[1]).toMatchObject({ kind: "list" });
  });

  it("puts the computer's id on listed sessions, gives credit back, and hands frames over in the order the channel numbered them", async () => {
    const { link, push, data } = rig();
    await settle();
    const heard: unknown[] = [];
    link.onFrame((f) => heard.push(f));
    push({ type: "data_sessions", chan: 5, upserts: [{ session: "s" }], removes: [] });
    push({ type: "data_blocks", chan: 5, epoch: 1, seq: 1, blocks: [{ text: "x".repeat(300_000) }] });
    expect(heard[0]).toMatchObject({ upserts: [{ session: "s", hostId: "mine" }] });
    await settle();
    expect(data().some((f) => f.type === "data_credit" && f.chan === 5 && f.bytes > 300_000)).toBe(true);
  });

  it("tells the transport once when a call is refused, and is no longer ready", async () => {
    const { link, calls } = rig(() => ({ ok: false, code: "denied" }));
    await settle();
    const failed = vi.fn();
    link.onFail(failed);
    link.send({ type: "data_close", chan: 3 });
    link.send({ type: "data_close", chan: 4 });
    await settle();
    expect(calls.filter((c) => c.command === "code_local_data")).toHaveLength(2);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(link.ready()).toBe(false);
  });

  it("carries only words with no files, and leaves what it cannot answer to the edge", async () => {
    const { link } = rig(() => ({ ok: true, result: { outcome: "done", text: "Gave the words to the session x" } }));
    await settle();
    expect(await link.words({ hostId: "mine", session: "s" }, { key: "k", text: "hi" })).toEqual({ state: "written" });
    expect(await link.words({ hostId: "mine", session: "s" }, { key: "k", text: "hi", attached: ["f"] })).toBeUndefined();
    const refused = rig(() => ({ ok: false, code: "denied" }));
    await settle();
    expect(await refused.link.words({ hostId: "mine", session: "s" }, { key: "k", text: "hi" })).toBeUndefined();
  });

  it("counts the path as failed when Rust drops the channel, once, so the streams go on through the edge", async () => {
    const { link, calls, end } = rig();
    await settle();
    const failed = vi.fn();
    link.onFail(failed);
    link.send({ type: "data_open", chan: 2 ** 30, kind: "remote_session", hostId: "mine", session: "a", credit: 1 });
    end();
    end();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(link.ready()).toBe(false);
    const before = calls.length;
    expect(link.send({ type: "data_close", chan: 2 ** 30 })).toBe(false);
    expect(calls).toHaveLength(before);
  });

  it("starts a session over the window's path under the device's id and key, and leaves a call it could not answer to the edge", async () => {
    const { link, calls } = rig(() => ({ ok: true, result: { outcome: "done", text: "Started" } }));
    await settle();
    const args = { key: "k1", session: "s".repeat(36), folder: "~/work", text: "go", model: "opus" };
    expect(await link.begin(args)).toEqual({ state: "written" });
    expect(calls.at(-1)).toMatchObject({
      command: "code_local_start",
      args: { hostId: "mine", requestId: "k1", session: args.session, folder: "~/work", text: "go", model: "opus" },
    });
    expect(await link.begin({ ...args, attached: ["f"] })).toBeUndefined();
    const refused = rig(() => ({ ok: false, code: "denied" }));
    await settle();
    expect(await refused.link.begin(args)).toBeUndefined();
  });
});

describe("a file over the window's own path", () => {
  // Tauri hands a raw part as an ArrayBuffer on its binary path, and as a plain number array on the postMessage path it falls back to when its fetch is refused
  const asked = async (deliver: (part: Uint8Array) => unknown) => {
    const { link, push, data } = rig();
    await settle();
    const edge: StreamLink = {
      send: () => true,
      onFrame: () => () => undefined,
      onBinary: () => () => undefined,
      takesStream: () => true,
      hostIds: () => ["mine"],
    };
    const transport = createTransport(edge, async () => ({ state: "written" }), link);
    const seen: string[] = [];
    const answer = transport.blob({ hostId: "mine", session: "s" }, { id: "path:~/a.png" }, (got, of) => seen.push(`${got}/${of}`));
    const chan = data().find((f) => f.type === "data_open" && f.kind === "blob")?.chan as number;
    expect(chan).toBeGreaterThanOrEqual(IPC_CHAN_BASE);
    push({ type: "data_ok", chan, bytes: 6, mediaType: "image/png" });
    push(deliver(encodePart(chan, 1, false, new Uint8Array([1, 2, 3]))));
    push(deliver(encodePart(chan, 2, true, new Uint8Array([4, 5, 6]))));
    return { answer: await answer, seen };
  };
  const SENT = [1, 2, 3, 4, 5, 6];

  it("is whole when each part comes as an ArrayBuffer, a view into a larger buffer, or a plain number array", async () => {
    const forms: [string, (part: Uint8Array) => unknown][] = [
      ["an ArrayBuffer", (part) => part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength)],
      ["a view at an offset", (part) => new Uint8Array([9, 9, 9, ...part, 9]).subarray(3, 3 + part.length)],
      ["a number array", (part) => Array.from(part)],
    ];
    for (const [form, deliver] of forms) {
      const { answer, seen } = await asked(deliver);
      expect(answer.ok && Array.from(answer.bytes), form).toEqual(SENT);
      expect(seen, form).toEqual(["0/6", "3/6", "6/6"]);
    }
  });

  it("drops an array that is not all bytes, without a throw, and never hands it on as a frame", async () => {
    const { link, push } = rig();
    await settle();
    const frames = vi.fn();
    const binaries = vi.fn();
    link.onFrame(frames);
    link.onBinary(binaries);
    for (const bad of [[1, 2, 256], [1, -1], [1.5], ["1"], [null], [[1]]]) push(bad);
    push([]);
    expect(frames).not.toHaveBeenCalled();
    expect(binaries).not.toHaveBeenCalled();
  });
});
