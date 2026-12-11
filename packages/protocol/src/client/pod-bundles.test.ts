// Pod bundles on the wire (client protocol, rule 1087, capability `pod_bundles`): the registry frame, a bundle's files in parts, the two requests a device sends, what a
// connection that did not say the capability is refused, and what a device does with them.
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame } from "./frames.ts";
import { type BundlesFrame, bundleDataFrameSchema, bundlesFrameSchema, MAX_POD_ITEMS, POD_PART_BYTES, podPartBytes } from "./pod-bundles.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 11, 12, 0, 0);
const HASH = "3fa1".repeat(16);
const item = (id: string) => ({
  id,
  kind: "app" as const,
  title: "Usage",
  subtitle: "Limits",
  source: "made" as const,
  label: "Made by your Sylo",
  version: 1,
  hash: HASH,
  outside: false,
});
const base64url = (bytes: number): string => "A".repeat(Math.ceil((bytes * 4) / 3));

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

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

describe("the registry frame", () => {
  it("lists at most 48 items, each id once, and none for an account without bundles", () => {
    expect(bundlesFrameSchema.safeParse({ type: "bundles", on: true, items: [item("usage")] }).success).toBe(true);
    const many = Array.from({ length: MAX_POD_ITEMS + 1 }, (_, n) => item(`app-${n}`));
    expect(bundlesFrameSchema.safeParse({ type: "bundles", on: true, items: many }).success).toBe(false);
    expect(bundlesFrameSchema.safeParse({ type: "bundles", on: true, items: [item("usage"), item("usage")] }).success).toBe(false);
    expect(bundlesFrameSchema.safeParse({ type: "bundles", on: false, items: [item("usage")] }).success).toBe(false);
  });

  it("refuses an id past 22 characters, a title with a line break and a hash that is not a SHA-256", () => {
    const frame = (change: object) => bundlesFrameSchema.safeParse({ type: "bundles", on: true, items: [{ ...item("usage"), ...change }] }).success;
    expect(frame({ id: "a".repeat(23) })).toBe(false);
    expect(frame({ title: "Use\nage" })).toBe(false);
    expect(frame({ hash: "abc" })).toBe(false);
    expect(frame({ source: "elsewhere" })).toBe(false);
  });
});

describe("a bundle's files in parts", () => {
  it("cuts a file into parts of 65536 bytes, the last holding the rest, and an empty file is one empty part", () => {
    expect(podPartBytes(65_537, 1)).toBe(POD_PART_BYTES);
    expect(podPartBytes(65_537, 2)).toBe(1);
    expect(podPartBytes(65_537, 3)).toBeUndefined();
    expect(podPartBytes(0, 1)).toBe(0);
  });

  it("takes a part whose data length follows from the size and refuses one that does not", () => {
    const part = { type: "bundle_data", id: "usage", hash: HASH, path: "view/index.html", size: 70_000, part: 2, parts: 2, files: 3 };
    expect(bundleDataFrameSchema.safeParse({ ...part, data: base64url(70_000 - POD_PART_BYTES) }).success).toBe(true);
    expect(bundleDataFrameSchema.safeParse({ ...part, data: base64url(70_000 - POD_PART_BYTES + 3) }).success).toBe(false);
    expect(bundleDataFrameSchema.safeParse({ ...part, parts: 3, data: base64url(70_000 - POD_PART_BYTES) }).success).toBe(false);
    expect(bundleDataFrameSchema.safeParse({ ...part, path: "../x", data: base64url(70_000 - POD_PART_BYTES) }).success).toBe(false);
  });

  it("answers an item it does not hold with missing and nothing else", () => {
    expect(bundleDataFrameSchema.safeParse({ type: "bundle_data", id: "usage", missing: true }).success).toBe(true);
    expect(bundleDataFrameSchema.safeParse({ type: "bundle_data", id: "usage", missing: true, path: "sylo.json" }).success).toBe(false);
    expect(bundleDataFrameSchema.safeParse({ type: "bundle_data", id: "usage" }).success).toBe(false);
  });
});

describe("the capability", () => {
  it("is sent neither frame to a connection that did not say pod_bundles, and refuses the two requests from it", () => {
    expect(() => encodeServerFrame({ type: "bundles", on: true, items: [] }, CAPS_MINOR)).toThrow();
    expect(() => encodeServerFrame({ type: "bundle_data", id: "usage", missing: true }, CAPS_MINOR)).toThrow();
    const wire = JSON.stringify({ v: 1, type: "bundle_remove", id: "usage" });
    expect(receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR })).toMatchObject({ ok: false, code: "unknown_frame" });
    const said = { role: "client", minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) } as const;
    expect(receiveClientFrame("open", wire, said)).toMatchObject({ ok: true, frame: { type: "bundle_remove" } });
  });

  it("is read and written by a full device alone", () => {
    const said = { role: "companion", minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) } as const;
    const wire = JSON.stringify({ v: 1, type: "bundle_get", id: "usage" });
    expect(receiveClientFrame("open", wire, said)).toMatchObject({ ok: false, code: "device_required" });
  });
});

describe("a device's connection", () => {
  it("sends bundle_get and bundle_remove only where the welcome named pod_bundles, never kept to send later", () => {
    const speaking = opened(["pod_bundles"]);
    expect(speaking.takesPodBundles).toBe(true);
    expect(sent(speaking.bundleGet("usage"))).toEqual([{ type: "bundle_get", id: "usage" }]);
    expect(sent(speaking.bundleRemove("usage"))).toEqual([{ type: "bundle_remove", id: "usage" }]);
    const silent = opened([]);
    expect(silent.takesPodBundles).toBe(false);
    expect(sent(silent.bundleGet("usage"))).toEqual([]);
    speaking.disconnected();
    expect(speaking.takesPodBundles).toBe(false);
    expect(sent(speaking.bundleRemove("usage"))).toEqual([]);
  });

  it("hears the registry and each part as events, and keeps the latest registry for a listener that starts late", () => {
    const chat = opened(["pod_bundles"]);
    const speech = { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) };
    const registry: BundlesFrame = { type: "bundles", on: true, items: [item("usage")] };
    const step = chat.received(encodeServerFrame(registry, speech));
    expect(step.events).toContainEqual({ kind: "bundles", bundles: registry });
    expect(chat.bundlesHeard).toEqual(registry);
    const part = { type: "bundle_data", id: "usage", missing: true } as const;
    expect(chat.received(encodeServerFrame(part, speech)).events).toContainEqual({ kind: "bundle_data", data: part });
    chat.disconnected();
    expect(chat.bundlesHeard).toBeUndefined();
  });

  it("reads the wire it writes", () => {
    const wire = encodeServerFrame({ type: "bundle_data", id: "usage", missing: true }, { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) });
    expect(decodeServerFrame(wire)).toMatchObject({ ok: true, frame: { type: "bundle_data", missing: true } });
  });
});
