// The storage in five parts (client protocol, rule 780): the helpers, the frame's checks and what a connection below the minor is sent.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { DEV_APP, DRIVE_CLASSES, DRIVE_USAGE_MINOR, driveAppIdSchema, inBarOrder, partsTotal } from "./drive.ts";
import { CODEC_MINOR, PROTOCOL_MINOR } from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";

const parts = DRIVE_CLASSES.map((name, index) => ({ class: name, bytes: (index + 1) * 10 }));
const frame = { type: "usage" as const, requestId: "u-1", used: 150, limit: 1000, parts, apps: [{ app: "price-watch", files: 1, data: 2, count: 1 }] };

describe("the storage in five parts", () => {
  it("is minor 230, which the codec, the protocol and the session speak", () => {
    expect(DRIVE_USAGE_MINOR).toBe(231);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(DRIVE_USAGE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(DRIVE_USAGE_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(DRIVE_USAGE_MINOR);
  });

  it("knows the bar's order and adds the parts", () => {
    expect(inBarOrder(parts)).toBe(true);
    expect(inBarOrder([...parts].reverse())).toBe(false);
    expect(inBarOrder(parts.slice(1))).toBe(false);
    expect(partsTotal(parts)).toBe(150);
  });

  it("takes an app id by the grammar of a name and refuses what is not one", () => {
    expect(driveAppIdSchema.safeParse(DEV_APP).success).toBe(true);
    expect(driveAppIdSchema.safeParse("price-watch").success).toBe(true);
    expect(driveAppIdSchema.safeParse("Jack's Notes").success).toBe(false);
    expect(driveAppIdSchema.safeParse("").success).toBe(false);
  });

  it("sends the parts and apps to a connection of the minor and used and limit alone below it", () => {
    expect(decodeServerFrame(encodeServerFrame(frame, DRIVE_USAGE_MINOR))).toEqual({ ok: true, frame });
    expect(decodeServerFrame(encodeServerFrame(frame, DRIVE_USAGE_MINOR - 1))).toEqual({
      ok: true,
      frame: { type: "usage", requestId: "u-1", used: 150, limit: 1000 },
    });
  });

  it("carries the places the room comes from to a connection of the minor, and a place of a kind it does not know is refused", () => {
    const places = [
      { id: "disk-1", kind: "disk" as const, role: "store" as const, used: 9, capacity: 90, state: "ready" as const, name: "This Mac" },
      { id: "cloud", kind: "cloud" as const, role: "backup" as const, used: 1, capacity: 10, state: "away" as const },
    ];
    const placed = { type: "usage" as const, requestId: "u-1", used: 10, limit: 100, places };
    const speaks = { minor: DRIVE_USAGE_MINOR, caps: new Set(["drive_places"]) };
    expect(decodeServerFrame(encodeServerFrame(placed, speaks))).toEqual({ ok: true, frame: placed });
    expect(decodeServerFrame(encodeServerFrame(placed, DRIVE_USAGE_MINOR - 1))).toEqual({
      ok: true,
      frame: { type: "usage", requestId: "u-1", used: 10, limit: 100 },
    });
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...placed, places: [{ ...places[0], kind: "bucket" }] })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "usage", requestId: "u-1", code: "no_keys", places })).ok).toBe(false);
  });

  it("names a bucket (s3) and a place that is leaving only to a connection that said drive_places", () => {
    const bucket = { id: "bk-1", kind: "s3" as const, role: "store" as const, used: 4, capacity: 50, state: "leaving" as const, name: "Photos" };
    const placed = { type: "usage" as const, requestId: "u-1", used: 10, limit: 100, places: [bucket] };
    const speaks = { minor: DRIVE_USAGE_MINOR, caps: new Set(["drive_places"]) };
    expect(decodeServerFrame(encodeServerFrame(placed, speaks))).toEqual({ ok: true, frame: placed });
    // red without the lowering: a connection that did not say it would be sent a kind it does not know
    expect(decodeServerFrame(encodeServerFrame(placed, DRIVE_USAGE_MINOR))).toEqual({
      ok: true,
      frame: { type: "usage", requestId: "u-1", used: 10, limit: 100 },
    });
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...placed, places: [{ ...bucket, state: "gone" }] })).ok).toBe(false);
  });

  it("refuses parts that do not add up, are out of order or carry a member it does not know, and apps without parts", () => {
    const bad = (extra: object) => decodeServerFrame(JSON.stringify({ v: 1, ...frame, ...extra })).ok;
    expect(bad({})).toBe(true);
    expect(bad({ used: 149 })).toBe(false);
    expect(bad({ parts: [...parts].reverse() })).toBe(false);
    expect(bad({ parts: parts.map((part) => ({ ...part, name: "x" })) })).toBe(false);
    expect(bad({ apps: [{ app: "a", files: 1, data: 1, count: 1, path: "/x" }] })).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "usage", requestId: "u-1", used: 1, limit: 2, apps: frame.apps })).ok).toBe(false);
  });
});
