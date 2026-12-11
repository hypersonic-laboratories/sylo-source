// A running session of another Sylo program moves to the computer (client protocol, capability `remote_move`): the frame's shape, who may send it and on what connection.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import { clientFrameSchema, DEVICE_ONLY_TYPES, PROTOCOL_MINOR, REMOTE_ANY_CLIENT_TYPES, type RemoteMoveFrame } from "./frames.ts";

const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const ask: RemoteMoveFrame = { type: "remote_move", requestId: "rq-1", hostId: "host-1", session: SESSION, mode: "now" };
const take = (role: "client" | "companion", caps: string[], frame: object = ask) =>
  receiveClientFrame("open", JSON.stringify({ v: 1, ...frame }), { role, minor: PROTOCOL_MINOR, caps: new Set(caps) });

describe("remote_move", () => {
  it("is a named capability with no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_move;
    expect(entry.minor).toBeUndefined();
    expect(ADVERTISED_CAPS).toContain("remote_move");
  });

  it("names a host, a session and one of three modes, and nothing more", () => {
    for (const mode of ["now", "when_idle", "cancel"]) {
      expect(clientFrameSchema.safeParse({ ...ask, mode }).success, mode).toBe(true);
    }
    expect(clientFrameSchema.safeParse({ ...ask, mode: "later" }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ ...ask, session: "not-a-session" }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ ...ask, force: true }).success).toBe(false);
    const { mode: _, ...without } = ask;
    expect(clientFrameSchema.safeParse(without).success).toBe(false);
  });

  it("is taken only from a full device that said remote_move: a companion is refused even with remote_any_client", () => {
    expect(take("client", ["remote_move"])).toMatchObject({ ok: true });
    expect(take("client", [])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("companion", ["remote_move", "remote_any_client"])).toMatchObject({ ok: false, code: "device_required" });
    expect(DEVICE_ONLY_TYPES.has("remote_move")).toBe(true);
    expect(REMOTE_ANY_CLIENT_TYPES.has("remote_move")).toBe(false);
  });
});
