// The computer's side of its phone calls (the home spec, rules 55 to 64), against a relay played by the test: a call is prepared and placed
// only on a tunnel whose relay said it places calls, the relay's answers are matched to what asked, and an ended call is taken a piece at a
// time, its parts kept before its record, and acknowledged only once kept; a tunnel that goes on the way leaves it unacknowledged.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { CallsDesk, RemoteEnding } from "../calls.ts";
import type { ToHomeFrame, ToRelayFrame } from "../home/frames.ts";
import { type HandedPart, HomeCalls } from "./calls.ts";

interface Relay {
  readonly calls: HomeCalls;
  readonly sent: ToRelayFrame[];
  readonly endings: RemoteEnding[];
  readonly parts: { readonly part: HandedPart; readonly bytes: Uint8Array }[];
  online: boolean;
}

function relay(): Relay {
  const sent: ToRelayFrame[] = [];
  const endings: RemoteEnding[] = [];
  const parts: { readonly part: HandedPart; readonly bytes: Uint8Array }[] = [];
  let online = true;
  const desk = {
    remoteEnded: async (ending: RemoteEnding) => {
      endings.push(ending);
      return "kept" as const;
    },
    remoteFrame: async () => undefined,
  } as unknown as CallsDesk;
  const calls = new HomeCalls({
    log: () => undefined,
    send: (frame) => {
      if (online) {
        sent.push(frame);
      }
      return online;
    },
    online: () => online,
    desk: () => desk,
    adopt: (_call, part, kept) => {
      parts.push({ part, bytes: kept });
      return true;
    },
  });
  return {
    calls,
    sent,
    endings,
    parts,
    get online() {
      return online;
    },
    set online(value: boolean) {
      online = value;
    },
  };
}

/** Waits for the runtime's next frame of `type`. */
async function next<T extends ToRelayFrame["type"]>(at: Relay, type: T): Promise<Extract<ToRelayFrame, { type: T }>> {
  for (let tries = 0; tries < 200; tries++) {
    const index = at.sent.findIndex((frame) => frame.type === type);
    if (index >= 0) {
      return at.sent.splice(index, 1)[0] as Extract<ToRelayFrame, { type: T }>;
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(`no ${type}`);
}

function bytes(length: number, fill: number): Uint8Array {
  return new Uint8Array(length).fill(fill);
}

describe("the computer's calls", () => {
  it("are offered only on a tunnel whose relay places them, and each answer goes to what asked", async () => {
    const at = relay();
    expect(at.calls.offered()).toBe(false);
    expect(await at.calls.prepare({ to: "+14152000100", name: "Bella Pasta", allowed: false })).toEqual({ ok: false, error: "unavailable" });
    expect(at.sent).toHaveLength(0);
    at.calls.welcomed(true);
    const preparing = at.calls.prepare({ to: "+14152000100", name: "Bella Pasta", allowed: true });
    const prepare = await next(at, "call_prepare");
    expect(prepare).toMatchObject({ to: "+14152000100", name: "Bella Pasta", allowed: true });
    await at.calls.frame({ type: "call_prepared", id: prepare.id, call: "call-1", to: "+14152000100", line: "allowed", records: true });
    expect(await preparing).toEqual({ ok: true, call: "call-1", to: "+14152000100", line: "allowed" });
    expect(at.calls.records()).toBe(true);

    const placing = at.calls.place({ call: "call-1", origin: "turn", askWait: 2, action: bytes(8, 1), approval: bytes(8, 2) });
    const place = await next(at, "call_place");
    expect(place).toMatchObject({ call: "call-1", origin: "turn", askWait: 2, action: encodeBase64url(bytes(8, 1)), approval: encodeBase64url(bytes(8, 2)) });
    expect(place).not.toHaveProperty("envelope");
    await at.calls.frame({ type: "call_placed", id: place.id, outcome: "dialled", run: "run-1" });
    expect(await placing).toEqual({ outcome: "dialled", run: "run-1" });

    // A place whose answer never comes, the tunnel gone first: cut off, never asked for again.
    const lost = at.calls.place({ call: "call-2", origin: "turn", askWait: 2, action: bytes(8, 1), approval: bytes(8, 2) });
    await next(at, "call_place");
    at.calls.closed();
    expect(await lost).toEqual({ outcome: "interrupted" });
    expect(at.calls.offered()).toBe(false);
  });

  it("takes an ended call's parts, then its record, keeps them, and only then acknowledges it", async () => {
    const at = relay();
    at.calls.welcomed(true);
    const record = bytes(40, 7);
    const words = bytes(20, 9);
    void at.calls.frame({
      type: "call_ended",
      call: "call-1",
      outcome: "booked",
      seconds: 61,
      ended: 1000,
      version: 3,
      words: encodeBase64url(words),
      record: record.length,
      parts: 1,
      sparks: 0,
    });
    const part = await next(at, "call_get");
    expect(part).toMatchObject({ call: "call-1", piece: 1, offset: 0 });
    await at.calls.frame({ type: "call_piece", id: part.id, size: 5, part: "part-1", blob: "blob-1", sequence: 0, offsetMs: 0, lengthMs: 5000 });
    at.calls.data(part.id, bytes(5, 3));
    const whole = await next(at, "call_get");
    expect(whole).toMatchObject({ piece: 0, offset: 0 });
    await at.calls.frame({ type: "call_piece", id: whole.id, size: record.length });
    at.calls.data(whole.id, record);
    expect(await next(at, "call_ack")).toEqual({ type: "call_ack", call: "call-1" });
    expect(at.parts).toEqual([{ part: { id: "part-1", blob: "blob-1", sequence: 0, offsetMs: 0, lengthMs: 5000 }, bytes: bytes(5, 3) }]);
    expect(at.endings).toHaveLength(1);
    expect(at.endings[0]).toMatchObject({
      callId: "call-1",
      outcome: "booked",
      seconds: 61,
      version: 3,
      record,
      words: decodeBase64url(encodeBase64url(words)),
    });
  });

  it("leaves an ending unacknowledged when the tunnel goes while it is taken", async () => {
    const at = relay();
    at.calls.welcomed(true);
    const ended: Extract<ToHomeFrame, { type: "call_ended" }> = {
      type: "call_ended",
      call: "call-1",
      outcome: "done",
      seconds: 5,
      ended: 1000,
      version: 2,
      words: encodeBase64url(bytes(4, 1)),
      record: 8,
      parts: 0,
    };
    void at.calls.frame(ended);
    await next(at, "call_get");
    at.calls.closed();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(at.sent.some((frame) => frame.type === "call_ack")).toBe(false);
    expect(at.endings).toHaveLength(0);
  });
});
