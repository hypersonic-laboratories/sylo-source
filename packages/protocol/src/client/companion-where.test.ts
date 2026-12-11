// A browser says which computer it runs on (client protocol rule 1103, capability `companion_where`).
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { companionWhereFrameSchema, devicesFrameSchema, type ServerFrame } from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 17, 12, 0, 0);

function sent(step: Step): unknown[] {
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

const login = { grant: "A".repeat(43), device: "A".repeat(22), exp: AT + 1000, first: AT, open: 1 };

describe("companion_where", () => {
  it("takes an id and an optional name, and nothing else", () => {
    const ok = (frame: Record<string, unknown>) => companionWhereFrameSchema.safeParse({ type: "companion_where", ...frame }).success;
    expect(ok({ machine: "Mac_Bison-1" })).toBe(true);
    expect(ok({ machine: "Mac_Bison-1", computer: "Bison" })).toBe(true);
    expect(ok({})).toBe(false);
    expect(ok({ machine: "not an id!" })).toBe(false);
    expect(ok({ machine: "Mac_Bison-1", computer: "Be\u0007ast" })).toBe(false);
    expect(ok({ machine: "Mac_Bison-1", place: "x" })).toBe(false);
  });

  it("is sent only where the welcome named companion_where", () => {
    expect(sent(opened(["companion_where"]).companionWhere("Mac_Bison-1", "Bison"))).toEqual([
      { type: "companion_where", machine: "Mac_Bison-1", computer: "Bison" },
    ]);
    expect(sent(opened(["companion_where"]).companionWhere("Mac_Bison-1"))).toEqual([{ type: "companion_where", machine: "Mac_Bison-1" }]);
    expect(sent(opened(["pod_bundles"]).companionWhere("Mac_Bison-1", "Bison"))).toEqual([]);
    expect(opened(["pod_bundles"]).takesCompanionWhere).toBe(false);
    expect(opened(["companion_where"]).takesCompanionWhere).toBe(true);
  });

  it("is refused from a connection that did not say the capability (unknown_frame)", () => {
    const wire = JSON.stringify({ v: 1, type: "companion_where", machine: "Mac_Bison-1" });
    const connection = { role: "companion", minor: CAPS_MINOR } as const;
    expect(receiveClientFrame("open", wire, connection)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, { ...connection, caps: new Set(["companion_where"]) })).toMatchObject({
      ok: true,
      frame: { type: "companion_where" },
    });
  });

  it("puts the computer on a listed login only for a client that said the capability", () => {
    const frame: ServerFrame = { type: "devices", devices: [], logins: [{ ...login, machine: "Mac_Bison-1", computer: "Bison" }] };
    expect(devicesFrameSchema.safeParse(frame).success).toBe(true);
    const caps = (names: string[]) => ({ minor: CAPS_MINOR, caps: new Set(names) });
    expect(JSON.parse(encodeServerFrame(frame, caps(["companion_where"]))).logins[0]).toMatchObject({ machine: "Mac_Bison-1", computer: "Bison" });
    const plain = JSON.parse(encodeServerFrame(frame, caps([]))).logins[0];
    expect(plain).not.toHaveProperty("machine");
    expect(plain).not.toHaveProperty("computer");
  });
});
