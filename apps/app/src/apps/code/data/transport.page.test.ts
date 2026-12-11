// A page is one or more `data_blocks` frames, `more` on all but the last, which says whether blocks remain either side; a stream's `more` never reads as history above.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { blockN } from "./fixture";
import { bindTransport, createTransport, getTransport, onTransportChange, type StreamLink, streamPathFor } from "./transport";
import type { DataFrame } from "./wire";

const KEY = { hostId: "h1", session: "s1" };

function rig() {
  const sent: Record<string, unknown>[] = [];
  let emit: (f: DataFrame) => void = () => undefined;
  const link: StreamLink = {
    send: (f) => {
      sent.push(f);
      return true;
    },
    onFrame: (l) => {
      emit = l;
      return () => undefined;
    },
    onBinary: () => () => undefined,
    takesStream: () => true,
  };
  return { transport: createTransport(link, async () => ({ state: "written" })), sent, emit: (f: DataFrame) => emit(f) };
}

afterEach(() => vi.useRealTimers());

describe("a page's answer", () => {
  it("joins the frames of a batch and ends on the one without `more`, which carries hasMoreBefore", async () => {
    const { transport, sent, emit } = rig();
    const asked = transport.page(KEY, { before: "b9", limit: 3 });
    const chan = sent.find((f) => f.kind === "remote_page")?.chan as number;
    emit({ type: "data_blocks", chan, epoch: 1, seq: 1, blocks: [blockN(1), blockN(2)], more: true });
    emit({ type: "data_blocks", chan, epoch: 1, seq: 1, blocks: [blockN(3)], hasMoreBefore: true, hasMoreAfter: false });
    const answer = await asked;
    expect(answer.ok && answer.frame.blocks.map((b) => b.id)).toEqual([blockN(1).id, blockN(2).id, blockN(3).id]);
    expect(answer.ok && answer.frame.hasMoreBefore).toBe(true);
  });

  it("says no more above when its last frame does not say", async () => {
    const { transport, sent, emit } = rig();
    const asked = transport.page(KEY, { before: "b9", limit: 3 });
    const chan = sent.find((f) => f.kind === "remote_page")?.chan as number;
    emit({ type: "data_blocks", chan, epoch: 1, seq: 1, blocks: [blockN(1)] });
    const answer = await asked;
    expect(answer.ok && answer.frame.hasMoreBefore).toBe(false);
  });
});

describe("a stream's frames", () => {
  it("never read `more` as history above", () => {
    const { transport, sent, emit } = rig();
    const heard: { hasMoreBefore?: boolean | undefined }[] = [];
    transport.watch(KEY, undefined, (f) => heard.push(f));
    const chan = sent.find((f) => f.kind === "remote_session")?.chan as number;
    emit({ type: "data_blocks", chan, epoch: 1, seq: 1, blocks: [blockN(1)], reset: true, more: true });
    expect(heard[0]?.hasMoreBefore).toBeUndefined();
  });
});

describe("a computer without the data plane", () => {
  it("answers unsupported once, and the screen falls back to the old path without opening the stream again", () => {
    const sent: Record<string, unknown>[] = [];
    let emit: (f: DataFrame) => void = () => undefined;
    const link: StreamLink = {
      send: (f) => {
        sent.push(f);
        return true;
      },
      onFrame: (l) => {
        emit = l;
        return () => undefined;
      },
      onBinary: () => () => undefined,
      takesStream: () => true,
    };
    bindTransport(link, async () => ({ state: "written" }));
    let changes = 0;
    const off = onTransportChange(() => changes++);
    expect(streamPathFor("old-host")).toBe(true);
    const heard: unknown[] = [];
    getTransport()?.watch({ hostId: "old-host", session: "s1" }, undefined, (f) => heard.push(f));
    const chan = sent.find((f) => f.kind === "remote_session")?.chan as number;
    emit({ type: "data_refused", chan, code: "unsupported" });
    expect(streamPathFor("old-host")).toBe(false);
    expect(streamPathFor("new-host")).toBe(true);
    expect(changes).toBe(1);
    emit({ type: "data_refused", chan, code: "unsupported" });
    expect(changes).toBe(1);
    expect(sent.filter((f) => f.kind === "remote_session")).toHaveLength(1);
    off();
    bindTransport(undefined);
  });
});
