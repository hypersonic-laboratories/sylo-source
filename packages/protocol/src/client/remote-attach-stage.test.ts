// A file picked for a session goes to the computer at once (client protocol, capability `remote_attach_stage`): the frame's shape, who may send it, and the thread's
// folder on a `remote_send`.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import { clientFrameSchema, PROTOCOL_MINOR, REMOTE_ANY_CLIENT_TYPES, type RemoteAttachStageFrame } from "./frames.ts";

const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const stage: RemoteAttachStageFrame = { type: "remote_attach_stage", requestId: "rq-1", hostId: "host-1", session: SESSION, folder: "~/proj", attach: "pic-1" };
const send = { type: "remote_send", requestId: "rq-2", hostId: "host-1", session: SESSION, text: "Look.", attachments: ["pic-1"], folder: "~/proj" };
const take = (role: "client" | "companion", caps: string[], frame: object) =>
  receiveClientFrame("open", JSON.stringify({ v: 1, ...frame }), { role, minor: PROTOCOL_MINOR, caps: new Set(caps) });

describe("remote_attach_stage", () => {
  it("is a named capability with no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_attach_stage;
    expect(entry.minor).toBeUndefined();
    expect(ADVERTISED_CAPS).toContain("remote_attach_stage");
  });

  it("names a host, a session, its folder and an attachment, with drop only as true, and nothing more", () => {
    expect(clientFrameSchema.safeParse(stage).success).toBe(true);
    expect(clientFrameSchema.safeParse({ ...stage, drop: true }).success).toBe(true);
    expect(clientFrameSchema.safeParse({ ...stage, drop: false }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ ...stage, session: "not-a-session" }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ ...stage, folder: "/etc" }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ ...stage, attach: "bad id" }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ ...stage, text: "x" }).success).toBe(false);
    const { folder: _, ...without } = stage;
    expect(clientFrameSchema.safeParse(without).success).toBe(false);
  });

  it("is taken only from a connection that said it; a companion also needs remote_any_client", () => {
    expect(take("client", ["remote_attach_stage"], stage)).toMatchObject({ ok: true });
    expect(take("client", [], stage)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("companion", ["remote_attach_stage"], stage)).toMatchObject({ ok: false, code: "device_required" });
    expect(take("companion", ["remote_attach_stage", "remote_any_client"], stage)).toMatchObject({ ok: true });
    expect(REMOTE_ANY_CLIENT_TYPES.has("remote_attach_stage")).toBe(true);
  });

  it("lets a remote_send name the thread's folder only from a connection that said it", () => {
    const caps = ["remote_attach", "remote_session_attach"];
    expect(take("client", [...caps, "remote_attach_stage"], send)).toMatchObject({ ok: true });
    expect(take("client", caps, send)).toMatchObject({ ok: false, code: "invalid_frame" });
    const { folder: _, ...plain } = send;
    expect(take("client", caps, plain)).toMatchObject({ ok: true });
    expect(clientFrameSchema.safeParse({ ...send, folder: "/etc" }).success).toBe(false);
  });
});
