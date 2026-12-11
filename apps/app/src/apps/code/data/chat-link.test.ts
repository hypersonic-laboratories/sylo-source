// The data plane rides the chat's socket but never the chat's state: a `data_blocks` frame and a binary part from the socket reach the Remote transport, and the
// chat store writes nothing (no snapshot listener wakes, the snapshot is the same object).
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { encodeDataPart } from "@sylo/protocol/data-plane";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AT, opened } from "@/core/chat/fake-edge";
import { streamLinkOf } from "../link";
import { bindTransport, getTransport } from "./transport";
import type { BlocksFrame, WatchKey } from "./wire";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => {
  bindTransport(undefined);
  vi.useRealTimers();
});

const SESSION = "11111111-1111-4111-8111-111111111111";
const KEY: WatchKey = { hostId: "host-1", session: SESSION };

describe("the data plane over the chat's socket", () => {
  it("is taken once the welcome names data_plane, and a data_open is written", async () => {
    const { store, socket } = await opened();
    expect(store.takesDataPlane).toBe(true);
    expect(store.dataSend({ type: "data_open", chan: 1, kind: "remote_list", hostId: "host-1" })).toBe(true);
    expect(socket.sent.some((f) => f.type === "data_open")).toBe(true);
    store.stop();
  });

  it("a data_blocks frame and a binary part reach the transport and write nothing in the chat store", async () => {
    const { store, socket } = await opened();
    const link = streamLinkOf(store);
    expect(link).toBeDefined();
    bindTransport(link, async () => ({ state: "written" }));
    const heard: BlocksFrame[] = [];
    getTransport()?.watch(KEY, undefined, (f) => heard.push(f));
    const open = socket.sent.find((f) => f.type === "data_open" && f.kind === "remote_session");
    expect(open).toBeDefined();
    const chan = (open as { chan: number }).chan;

    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    const was = store.getSnapshot();
    const frame = encodeServerFrame(
      {
        type: "data_blocks",
        chan,
        epoch: 1,
        seq: 1,
        blocks: [{ id: "b1", order: "o1", ts: "2026-11-11T10:00:00.000Z", role: "assistant", kind: "text", text: "hello" }],
      } as never,
      { minor: 999, caps: new Set(["data_plane"]) },
    );
    socket.onmessage?.({ data: frame });
    const part = encodeDataPart({ chan: 99, part: 1, last: true, bytes: new Uint8Array([1, 2, 3]) });
    socket.onmessage?.({ data: part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength) });

    expect(heard).toHaveLength(1);
    expect(heard[0]?.blocks[0]?.id).toBe("b1");
    expect(calls).toBe(0);
    expect(store.getSnapshot()).toBe(was);
    store.stop();
  });
});
