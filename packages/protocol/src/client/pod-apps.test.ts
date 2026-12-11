// A pod app's calls on the wire (client protocol rule 1088, capability `pod_bundles`): the call a device forwards, its answer, the grant a device sends and the grants it is told.
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, FrameError, type ServerFrame } from "./frames.ts";
import {
  appActivityFrameSchema,
  appActivityListFrameSchema,
  appCallFrameSchema,
  appGrantFrameSchema,
  appGrantsFrameSchema,
  appResultFrameSchema,
  MAX_APP_CALL_BYTES,
  MAX_APP_RESULT_BYTES,
} from "./pod-bundles.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 11, 12, 0, 0);
const said = { role: "client", minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) } as const;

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

describe("app_call", () => {
  const call = { type: "app_call", app: "usage", call: "c-1", method: "host.fetch", args: { url: "http://127.0.0.1:4317/api/profiles" } };

  it("takes a method the bridge names, an id and arguments of at most 256 KiB", () => {
    expect(appCallFrameSchema.safeParse(call).success).toBe(true);
    expect(appCallFrameSchema.safeParse({ ...call, args: undefined }).success).toBe(false);
    expect(appCallFrameSchema.safeParse({ type: "app_call", app: "usage", call: "c-1", method: "kv.get" }).success).toBe(true);
    expect(appCallFrameSchema.safeParse({ ...call, method: "Kv.Get; drop" }).success).toBe(false);
    expect(appCallFrameSchema.safeParse({ ...call, call: "has space" }).success).toBe(false);
    expect(appCallFrameSchema.safeParse({ ...call, app: "a".repeat(23) }).success).toBe(false);
    expect(appCallFrameSchema.safeParse({ ...call, args: { text: "x".repeat(MAX_APP_CALL_BYTES + 1) } }).success).toBe(false);
  });

  it("is refused from a connection that did not say pod_bundles and from a companion", () => {
    const wire = JSON.stringify({ v: 1, ...call });
    expect(receiveClientFrame("open", wire, { role: "client", minor: CAPS_MINOR })).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, said)).toMatchObject({ ok: true, frame: { type: "app_call" } });
    expect(receiveClientFrame("open", wire, { ...said, role: "companion" })).toMatchObject({ ok: false, code: "device_required" });
  });
});

describe("app_result", () => {
  it("is a result or one fixed code, never both", () => {
    expect(appResultFrameSchema.safeParse({ type: "app_result", call: "c-1", ok: true, result: { rows: [] } }).success).toBe(true);
    expect(appResultFrameSchema.safeParse({ type: "app_result", call: "c-1", ok: false, error: { code: "not_granted" } }).success).toBe(true);
    expect(appResultFrameSchema.safeParse({ type: "app_result", call: "c-1", ok: false, error: { code: "rate_limited", retryAfter: 3 } }).success).toBe(true);
    expect(appResultFrameSchema.safeParse({ type: "app_result", call: "c-1", ok: false }).success).toBe(false);
    expect(appResultFrameSchema.safeParse({ type: "app_result", call: "c-1", ok: true, error: { code: "failed" } }).success).toBe(false);
    expect(appResultFrameSchema.safeParse({ type: "app_result", call: "c-1", ok: false, error: { code: "words of a provider" } }).success).toBe(false);
  });
});

describe("app_grant and app_grants", () => {
  it("name each capability once, at most twelve, in the bundle standard's grammar", () => {
    expect(appGrantFrameSchema.safeParse({ type: "app_grant", app: "usage", version: 1, capabilities: ["host.fetch", "ai"] }).success).toBe(true);
    expect(appGrantFrameSchema.safeParse({ type: "app_grant", app: "usage", version: 1, capabilities: [] }).success).toBe(true);
    expect(appGrantFrameSchema.safeParse({ type: "app_grant", app: "usage", version: 1, capabilities: ["ai", "ai"] }).success).toBe(false);
    expect(appGrantFrameSchema.safeParse({ type: "app_grant", app: "usage", version: 0, capabilities: [] }).success).toBe(false);
    expect(appGrantFrameSchema.safeParse({ type: "app_grant", app: "usage", version: 1, capabilities: ["Host Fetch"] }).success).toBe(false);
    const many = Array.from({ length: 13 }, (_, n) => `cap${"abcdefghijklm"[n]}`);
    expect(appGrantFrameSchema.safeParse({ type: "app_grant", app: "usage", version: 1, capabilities: many }).success).toBe(false);
    expect(appGrantsFrameSchema.safeParse({ type: "app_grants", apps: [{ app: "usage", version: 1, capabilities: ["ai"] }] }).success).toBe(true);
    const twice = { app: "usage", version: 1, capabilities: [] };
    expect(appGrantsFrameSchema.safeParse({ type: "app_grants", apps: [twice, twice] }).success).toBe(false);
  });

  it("carry the Drive folders only of a Drive capability that is granted, once each, as folder paths", () => {
    const base = { type: "app_grant", app: "usage", version: 1 } as const;
    const folders = [{ capability: "drive.read", folders: ["Taxes", "Taxes/2025"] }];
    expect(appGrantFrameSchema.safeParse({ ...base, capabilities: ["drive.read"], folders }).success).toBe(true);
    expect(appGrantFrameSchema.safeParse({ ...base, capabilities: ["drive.write"], folders }).success).toBe(false);
    expect(appGrantFrameSchema.safeParse({ ...base, capabilities: ["drive.read"], folders: [...folders, ...folders] }).success).toBe(false);
    expect(appGrantFrameSchema.safeParse({ ...base, capabilities: ["drive.read"], folders: [{ capability: "drive.read", folders: [] }] }).success).toBe(false);
    expect(appGrantFrameSchema.safeParse({ ...base, capabilities: ["drive.read"], folders: [{ capability: "drive.read", folders: ["../x"] }] }).success).toBe(
      false,
    );
    expect(appGrantFrameSchema.safeParse({ ...base, capabilities: ["ai"], folders: [{ capability: "ai", folders: ["Taxes"] }] }).success).toBe(false);
    expect(appGrantsFrameSchema.safeParse({ type: "app_grants", apps: [{ app: "usage", version: 1, capabilities: ["drive.read"], folders }] }).success).toBe(
      true,
    );
    expect(appGrantsFrameSchema.safeParse({ type: "app_grants", apps: [{ app: "usage", version: 1, capabilities: ["ai"], folders }] }).success).toBe(false);
  });

  it("is sent only to a connection that said pod_bundles", () => {
    const frame: ServerFrame = { type: "app_grants", apps: [] };
    expect(() => encodeServerFrame(frame, CAPS_MINOR)).toThrow();
    expect(() => encodeServerFrame({ type: "app_result", call: "c-1", ok: true, result: 1 }, CAPS_MINOR)).toThrow();
    expect(() => encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) })).not.toThrow();
  });
});

describe("app_activity_list and app_activity", () => {
  it("asks by app and lists methods with times and outcomes, no more than fifty, nothing else", () => {
    expect(appActivityListFrameSchema.safeParse({ type: "app_activity_list", app: "usage" }).success).toBe(true);
    expect(appActivityListFrameSchema.safeParse({ type: "app_activity_list", app: "usage", extra: 1 }).success).toBe(false);
    const item = { at: 1, method: "kv.get", ok: true };
    expect(appActivityFrameSchema.safeParse({ type: "app_activity", app: "usage", items: [item] }).success).toBe(true);
    expect(appActivityFrameSchema.safeParse({ type: "app_activity", app: "usage", items: [{ ...item, args: {} }] }).success).toBe(false);
    expect(appActivityFrameSchema.safeParse({ type: "app_activity", app: "usage", items: Array.from({ length: 51 }, () => item) }).success).toBe(false);
  });

  it("travels only where pod_bundles was said, and carries folders on a grant", () => {
    const speaking = opened(["pod_bundles"]);
    expect(sent(speaking.appActivityList("usage"))).toEqual([{ type: "app_activity_list", app: "usage" }]);
    expect(sent(opened([]).appActivityList("usage"))).toEqual([]);
    const folders = [{ capability: "drive.read" as const, folders: ["Notes"] }];
    expect(sent(speaking.appGrant("usage", 2, ["drive.read"], folders))).toEqual([
      { type: "app_grant", app: "usage", version: 2, capabilities: ["drive.read"], folders },
    ]);
    const heard: ServerFrame = { type: "app_activity", app: "usage", items: [{ at: 1, method: "kv.get", ok: true }] };
    const speech = { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) };
    expect(speaking.received(encodeServerFrame(heard, speech)).events).toContainEqual({ kind: "app_activity", activity: heard });
    expect(() => encodeServerFrame(heard, CAPS_MINOR)).toThrow();
  });
});

describe("a device's connection", () => {
  it("sends app_call and app_grant only where the welcome named pod_bundles", () => {
    const speaking = opened(["pod_bundles"]);
    expect(sent(speaking.appCall("usage", "c-1", "kv.get", { key: "k" }))).toEqual([
      { type: "app_call", app: "usage", call: "c-1", method: "kv.get", args: { key: "k" } },
    ]);
    expect(sent(speaking.appGrant("usage", 2, ["ai"]))).toEqual([{ type: "app_grant", app: "usage", version: 2, capabilities: ["ai"] }]);
    const silent = opened([]);
    expect(sent(silent.appCall("usage", "c-1", "kv.get"))).toEqual([]);
    expect(sent(silent.appGrant("usage", 1, []))).toEqual([]);
  });

  it("hears the answer and the grants as events and keeps the latest grants for a late listener", () => {
    const chat = opened(["pod_bundles"]);
    const speech = { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) };
    const result = { type: "app_result", call: "c-1", ok: true, result: null } as const;
    expect(chat.received(encodeServerFrame(result, speech)).events).toContainEqual({ kind: "app_result", result });
    const grants: ServerFrame = { type: "app_grants", apps: [{ app: "usage", version: 1, capabilities: ["host.fetch"] }] };
    expect(chat.received(encodeServerFrame(grants, speech)).events).toContainEqual({ kind: "app_grants", grants });
    expect(chat.appGrantsHeard).toEqual(grants);
    chat.disconnected();
    expect(chat.appGrantsHeard).toBeUndefined();
  });
});

describe("app_routine and app_routines (rule 1094)", () => {
  const frame = { type: "app_routine", app: "usage", version: 1, run: "refresh", intent: "AAAA" } as const;

  it("is sent and heard only where the welcome named pod_app_routines", () => {
    const speaking = opened(["pod_app_routines"]);
    expect(sent(speaking.appRoutine("usage", 1, "refresh", "AAAA"))).toEqual([frame]);
    expect(sent(opened(["pod_bundles"]).appRoutine("usage", 1, "refresh", "AAAA"))).toEqual([]);
    const told: ServerFrame = { type: "app_routines", app: "usage", items: [{ run: "refresh", state: "kept" }] };
    expect(speaking.received(encodeServerFrame(told, { minor: CAPS_MINOR, caps: new Set(["pod_app_routines"]) })).events).toContainEqual({
      kind: "app_routines",
      routines: told,
    });
    expect(() => encodeServerFrame(told, { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) })).toThrow();
  });

  it("is refused from a connection that did not say the capability, and from a companion", () => {
    const wire = JSON.stringify({ v: 1, ...frame });
    const speaking = { role: "client", minor: CAPS_MINOR, caps: new Set(["pod_app_routines"]) } as const;
    expect(receiveClientFrame("open", wire, said)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, speaking)).toMatchObject({ ok: true, frame: { type: "app_routine" } });
    expect(receiveClientFrame("open", wire, { ...speaking, role: "companion" })).toMatchObject({ ok: false, code: "device_required" });
  });

  it("lists an app's routine flagged to a connection that said the capability, and not at all to one that did not", () => {
    const listed = {
      routine: "AAAAAAAAAAAAAAAAAAAAAA",
      schedule: { tz: "UTC", at: [60] },
      scopes: [{ scope: "core", epoch: 1 }],
      root: "r".repeat(43),
      intent: "r".repeat(43),
      exp: AT + 86_400_000,
      state: "active",
      app: true,
    };
    const listing = { type: "routines", routines: [listed] } as unknown as ServerFrame;
    const told = (caps: string[]) => JSON.parse(encodeServerFrame(listing, { minor: CAPS_MINOR, caps: new Set(caps) })).routines as unknown[];
    expect(told(["pod_app_routines"])).toHaveLength(1);
    expect(told([])).toHaveLength(0);
  });
});

describe("an app's numbers (rule 1097, capability pod_app_numbers)", () => {
  const numbers = { role: "client", minor: CAPS_MINOR, caps: new Set(["pod_bundles", "pod_app_numbers"]) } as const;
  const speech = { minor: CAPS_MINOR, caps: new Set(["pod_bundles", "pod_app_numbers"]) };
  // The shape of an Open-Meteo answer: fractions in the data, and a latitude.
  const weather = { latitude: 37.77, longitude: -122.42, current: { temperature_2m: 12.3, wind_speed_10m: 4.5e-1 }, hourly: [1, 2.5, 1e21] };

  it("round-trips an answer with decimals", () => {
    const frame: ServerFrame = { type: "app_result", call: "c-1", ok: true, result: weather };
    expect(decodeServerFrame(encodeServerFrame(frame, speech))).toEqual({ ok: true, frame });
  });

  it("takes an args object with a latitude only from a connection that said the capability", () => {
    const wire = JSON.stringify({ v: 1, type: "app_call", app: "usage", call: "c-1", method: "kv.set", args: { key: "place", value: { lat: 37.77 } } });
    expect(receiveClientFrame("open", wire, numbers)).toMatchObject({ ok: true, frame: { type: "app_call", args: { value: { lat: 37.77 } } } });
    expect(receiveClientFrame("open", wire, said)).toMatchObject({ ok: false, code: "malformed" });
  });

  it("keeps every other member, and every other frame, strict", () => {
    const outside = JSON.stringify({ v: 1, type: "app_call", app: "usage", call: "c-1", method: "kv.get", args: {}, extra: 1.5 });
    expect(receiveClientFrame("open", outside, numbers)).toMatchObject({ ok: false, code: "malformed" });
    expect(receiveClientFrame("open", JSON.stringify({ v: 1, type: "ping", args: { a: 1.5 } }), numbers)).toMatchObject({ ok: false, code: "malformed" });
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "pong", result: 1.5 }))).toMatchObject({ ok: false, code: "malformed" });
  });

  it("lowers an answer with a fraction to a named failure for a connection without the capability", () => {
    const frame: ServerFrame = { type: "app_result", call: "c-1", ok: true, result: weather };
    expect(decodeServerFrame(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) }))).toEqual({
      ok: true,
      frame: { type: "app_result", call: "c-1", ok: false, error: { code: "invalid" } },
    });
    const whole: ServerFrame = { type: "app_result", call: "c-1", ok: true, result: { t: 12 } };
    expect(decodeServerFrame(encodeServerFrame(whole, { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) }))).toEqual({ ok: true, frame: whole });
  });

  it("does not send what the receiver would refuse: an unpaired surrogate in an answer", () => {
    const frame: ServerFrame = { type: "app_result", call: "c-1", ok: true, result: { text: "bad \ud800 text" } };
    expect(() => encodeServerFrame(frame, speech)).toThrow(FrameError);
  });

  it("caps an answer at 120 KiB", () => {
    expect(appResultFrameSchema.safeParse({ type: "app_result", call: "c-1", ok: true, result: { text: "x".repeat(MAX_APP_RESULT_BYTES) } }).success).toBe(
      false,
    );
    expect(appResultFrameSchema.safeParse({ type: "app_result", call: "c-1", ok: true, result: { text: "x".repeat(MAX_APP_RESULT_BYTES - 64) } }).success).toBe(
      true,
    );
  });

  it("fails a call at once when the client cannot read its answer, or the server cannot read its arguments", () => {
    const chat = opened(["pod_bundles"]);
    const refused = JSON.stringify({ v: 1, type: "app_result", call: "c-9", ok: true, result: { t: 1 }, extra: 2.5 });
    expect(chat.received(refused).events).toContainEqual({
      kind: "app_result",
      result: { type: "app_result", call: "c-9", ok: false, error: { code: "invalid" } },
    });
    const step = chat.appCall("usage", "c-2", "kv.set", { value: { lat: 37.77 } });
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "app_result", result: { type: "app_result", call: "c-2", ok: false, error: { code: "invalid" } } });
    const speaking = opened(["pod_bundles", "pod_app_numbers"]);
    expect(sent(speaking.appCall("usage", "c-3", "kv.set", { value: { lat: 37.77 } }))).toHaveLength(1);
  });
});
