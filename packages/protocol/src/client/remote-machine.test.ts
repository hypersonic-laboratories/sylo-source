// What a computer's Remote switch and macOS folder access look like on the wire (capability `remote_machine`, rules 844 and 1051): `off` on a folder list, `access` on a
// session that cannot be read, `folder_access` on a refusal, each lowered for a connection that does not speak the name, and no way for a client to turn Remote on.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { CAPS } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, FrameError } from "./codec.ts";
import { clientFrameSchema, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";

const speaking = { minor: PROTOCOL_MINOR, caps: new Set(["remote_machine"]) };
const bare = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
const SESSION = "0a1b2c3d-0000-4000-8000-0000000000e1";

const sessions = (extra: object): ServerFrame => ({
  type: "remote_sessions",
  requestId: "rq-1",
  sessions: [{ hostId: "host-1", session: SESSION, readable: false, folder: "~/Documents/notes", title: "Plan", state: "ended", at: 1, ...extra }],
});

describe("a computer says Remote is off there, and a session needs macOS folder access (capability remote_machine)", () => {
  test("is a named capability, not a minor", () => {
    expect(CAPS.remote_machine).toHaveProperty("what");
    expect(CAPS.remote_machine).not.toHaveProperty("minor");
  });

  test("`off` on a folder list is sent to a connection that speaks it and lowered away for any other", () => {
    const off: ServerFrame = { type: "remote_folder_list", requestId: "rq-1", hostId: "host-1", folders: [], off: true };
    const empty: ServerFrame = { type: "remote_folder_list", requestId: "rq-1", hostId: "host-1", folders: [] };
    expect(decodeServerFrame(encodeServerFrame(off, speaking))).toEqual({ ok: true, frame: off });
    expect(decodeServerFrame(encodeServerFrame(off, bare))).toEqual({ ok: true, frame: empty });
    expect(decodeServerFrame(encodeServerFrame(off, PROTOCOL_MINOR))).toEqual({ ok: true, frame: empty });
    // an off computer lists no folder, and `off` is only ever true
    const folder = { path: "~/Developer/app", name: "app", kind: "project" as const };
    expect(() => encodeServerFrame({ ...off, folders: [folder] }, speaking)).toThrow(FrameError);
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...off, off: false }))).toMatchObject({ ok: false });
  });

  test("`access` on a session that cannot be read is sent to a connection that speaks it and lowered away for any other, which still reads it as not readable", () => {
    for (const place of ["desktop", "documents", "downloads", "icloud"]) {
      const frame = sessions({ access: place });
      expect(decodeServerFrame(encodeServerFrame(frame, speaking))).toEqual({ ok: true, frame });
    }
    const lowered = sessions({});
    expect(decodeServerFrame(encodeServerFrame(sessions({ access: "documents" }), bare))).toEqual({ ok: true, frame: lowered });
    expect(decodeServerFrame(encodeServerFrame(sessions({ access: "documents" }), PROTOCOL_MINOR))).toEqual({ ok: true, frame: lowered });
    // only a place the wire names, and only with `readable` false
    expect(() => encodeServerFrame(sessions({ access: "library" }), speaking)).toThrow(FrameError);
    expect(() => encodeServerFrame(sessions({ readable: undefined, access: "desktop" }), speaking)).toThrow(FrameError);
  });

  test("the refusal `folder_access` carries its place to a connection that speaks it and is `not_found` without a detail for any other", () => {
    const refused: ServerFrame = { type: "remote_result", requestId: "rq-1", outcome: "refused", code: "folder_access", detail: "icloud" };
    expect(decodeServerFrame(encodeServerFrame(refused, speaking))).toEqual({ ok: true, frame: refused });
    const lowered = { type: "remote_result", requestId: "rq-1", outcome: "refused", code: "not_found" };
    expect(decodeServerFrame(encodeServerFrame(refused, bare))).toEqual({ ok: true, frame: lowered });
    expect(decodeServerFrame(encodeServerFrame(refused, PROTOCOL_MINOR))).toEqual({ ok: true, frame: lowered });
    // any other refusal is left as it is
    const other: ServerFrame = { type: "remote_result", requestId: "rq-1", outcome: "refused", code: "not_allowed", detail: "mode" };
    expect(decodeServerFrame(encodeServerFrame(other, bare))).toEqual({ ok: true, frame: other });
  });

  test("no frame a client sends carries a member that sets Remote on a computer: the switch is the person's, on that computer", () => {
    // Every member name of every schema in frames.ts: none is `turnOn`, `setRemote` or `remoteOn` (the host's own switch is not on this wire). `remote` is only what a host and `hosts`
    // say of how Remote stands, never a setting, so it is held out of the client frames below instead.
    const source = readFileSync(new URL("frames.ts", import.meta.url), "utf8");
    const members = [...source.matchAll(/^\s+([A-Za-z_][A-Za-z0-9_]*)\??: /gmu)].map((match) => match[1]);
    for (const name of ["turnOn", "setRemote", "remoteOn", "codingSessions", "setCodingSessions"]) {
      expect(members, `a schema member named ${name}`).not.toContain(name);
    }
    for (const option of clientFrameSchema.options) {
      expect(Object.keys(option.shape), `a client frame ${option.shape.type.value} with a member named remote`).not.toContain("remote");
    }
  });
});
