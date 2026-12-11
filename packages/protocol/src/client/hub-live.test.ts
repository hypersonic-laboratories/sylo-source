// The Hub read through the Sylo (capability `hub_live`): the frames' shapes, and that only a connection that said the capability speaks them.
import { describe, expect, it } from "vitest";
import { CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import type { ServerFrame } from "./frames.ts";
import { hubBlobFrameSchema, hubDataFrameSchema, hubGetFrameSchema, hubStateFrameSchema } from "./hub-live.ts";
import { ChatSession, type Step } from "./session.ts";

const HASH = "a".repeat(64);
const speaking = { minor: CAPS_MINOR, caps: new Set(["hub_live"]) };

describe("the Hub through the Sylo (capability hub_live)", () => {
  it("is a named capability with no minor", () => {
    const named: { readonly what?: string; readonly minor?: number } = CAPS.hub_live;
    expect(named.what).toBeDefined();
    expect(named.minor).toBeUndefined();
  });

  it("asks for the head with the number held, or a file by its hash, and nothing else", () => {
    expect(hubGetFrameSchema.safeParse({ type: "hub_get" }).success).toBe(true);
    expect(hubGetFrameSchema.safeParse({ type: "hub_get", seq: 7 }).success).toBe(true);
    expect(hubGetFrameSchema.safeParse({ type: "hub_get", seq: -1 }).success).toBe(false);
    expect(hubGetFrameSchema.safeParse({ type: "hub_get", seq: 1, extra: 1 }).success).toBe(false);
    expect(hubBlobFrameSchema.safeParse({ type: "hub_blob", hash: HASH }).success).toBe(true);
    expect(hubBlobFrameSchema.safeParse({ type: "hub_blob", hash: "../x" }).success).toBe(false);
  });

  it("answers a head with its index, or unchanged, or unavailable: exactly one", () => {
    expect(hubStateFrameSchema.safeParse({ type: "hub_state", head: "AAEC", index: HASH }).success).toBe(true);
    expect(hubStateFrameSchema.safeParse({ type: "hub_state", unchanged: true }).success).toBe(true);
    expect(hubStateFrameSchema.safeParse({ type: "hub_state", unavailable: true }).success).toBe(true);
    expect(hubStateFrameSchema.safeParse({ type: "hub_state" }).success).toBe(false);
    expect(hubStateFrameSchema.safeParse({ type: "hub_state", head: "AAEC" }).success).toBe(false);
    expect(hubStateFrameSchema.safeParse({ type: "hub_state", head: "AAEC", index: HASH, unchanged: true }).success).toBe(false);
    expect(hubStateFrameSchema.safeParse({ type: "hub_state", head: "x".repeat(2800), index: HASH }).success).toBe(false);
  });

  it("answers a file in counted parts, or missing", () => {
    expect(hubDataFrameSchema.safeParse({ type: "hub_data", hash: HASH, part: 1, parts: 2, data: "AAEC" }).success).toBe(true);
    expect(hubDataFrameSchema.safeParse({ type: "hub_data", hash: HASH, part: 2, parts: 2, last: true, data: "AAEC" }).success).toBe(true);
    expect(hubDataFrameSchema.safeParse({ type: "hub_data", hash: HASH, part: 1, parts: 2, last: true, data: "AAEC" }).success).toBe(false);
    expect(hubDataFrameSchema.safeParse({ type: "hub_data", hash: HASH, missing: true }).success).toBe(true);
    expect(hubDataFrameSchema.safeParse({ type: "hub_data", hash: HASH, missing: true, data: "AAEC" }).success).toBe(false);
    expect(hubDataFrameSchema.safeParse({ type: "hub_data", hash: HASH }).success).toBe(false);
  });

  it("is spoken only by a connection that said the capability", () => {
    const state = { type: "hub_state", unchanged: true } as const;
    expect(encodeServerFrame(state, speaking)).toContain("hub_state");
    expect(() => encodeServerFrame(state, { minor: CAPS_MINOR, caps: new Set() })).toThrow();
    for (const body of [
      { type: "hub_get", seq: 3 },
      { type: "hub_blob", hash: HASH },
    ]) {
      const wire = JSON.stringify({ v: 1, ...body });
      const client = { role: "client", minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) } as const;
      expect(receiveClientFrame("open", wire, client)).toMatchObject({ ok: false, code: "unknown_frame" });
      expect(receiveClientFrame("open", wire, { ...client, caps: new Set(["hub_live"]) })).toMatchObject({ ok: true, frame: { type: body.type } });
      // a browser's companion reads the Hub too: the frames are public signed bytes, not a device's own
      expect(receiveClientFrame("open", wire, { role: "companion", minor: CAPS_MINOR, caps: new Set(["hub_live"]) })).toMatchObject({ ok: true });
    }
  });
});

const AT = 1_700_000_000_000;
const sentBy = (step: Step) =>
  step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
function opened(caps: string[]): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }));
  }
  return chat;
}

describe("a device's connection", () => {
  it("asks for the Hub only where the welcome named hub_live, and hears the answers as events", () => {
    const chat = opened(["hub_live"]);
    expect(chat.takesHubLive).toBe(true);
    expect(sentBy(chat.hubGet(4))).toEqual([{ type: "hub_get", seq: 4 }]);
    expect(sentBy(chat.hubGet())).toEqual([{ type: "hub_get" }]);
    expect(sentBy(chat.hubBlob(HASH))).toEqual([{ type: "hub_blob", hash: HASH }]);
    const state = { type: "hub_state", unchanged: true } as const;
    expect(chat.received(encodeServerFrame(state, speaking)).events).toContainEqual({ kind: "hub_state", state });
    const data = { type: "hub_data", hash: HASH, missing: true } as const;
    expect(chat.received(encodeServerFrame(data, speaking)).events).toContainEqual({ kind: "hub_data", data });
    const silent = opened([]);
    expect(silent.takesHubLive).toBe(false);
    expect(sentBy(silent.hubGet())).toEqual([]);
    expect(sentBy(silent.hubBlob(HASH))).toEqual([]);
  });
});
