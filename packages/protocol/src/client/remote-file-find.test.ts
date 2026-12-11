// A file found by its bare name under a session's folders (client protocol, rule 1111, capability `remote_file_find`): the asking frame's limits, who may send it and on
// what connection, and the answer's shape.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS, CAPS_MINOR } from "./caps.ts";
import { CAP_CLIENT_CHECKS, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  CAP_LOWERINGS,
  clientFrameSchema,
  DEVICE_ONLY_TYPES,
  PROTOCOL_MINOR,
  REMOTE_ANY_CLIENT_TYPES,
  type RemoteFileFindFrame,
  type RemoteFileFoundFrame,
  type ServerFrame,
  serverFrameSchema,
  typeMinors,
} from "./frames.ts";

// biome-ignore lint/security/noSecrets: a run id of 16 hex digits, which only looks random.
const RUN = "r0123456789abcdef";
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const ask: RemoteFileFindFrame = { type: "remote_file_find", requestId: "rq-1", hostId: "host-1", session: SESSION, name: "plan.md" };
const answer: RemoteFileFoundFrame = {
  type: "remote_file_found",
  requestId: "rq-1",
  name: "plan.md",
  paths: ["/work/notes/deep/plan.md", "/work/old/plan.md"],
  more: 0,
  cut: false,
};
const accepts = (frame: unknown) => clientFrameSchema.safeParse(frame).success;
const heard = (frame: unknown) => serverFrameSchema.safeParse(frame).success;
const take = (role: "client" | "companion", caps: readonly string[], frame: unknown = ask) =>
  receiveClientFrame("open", JSON.stringify({ v: 1, ...(frame as object) }), { role, minor: PROTOCOL_MINOR, caps: new Set(caps) });

describe("the capability", () => {
  it("is a named capability with no minor, advertised, checked on the ask and lowered for the answer", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_file_find;
    expect(entry.minor).toBeUndefined();
    expect(ADVERTISED_CAPS).toContain("remote_file_find");
    expect(CAP_CLIENT_CHECKS.map(([cap]) => cap)).toContain("remote_file_find");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("remote_file_find");
    expect(typeMinors.get("remote_file_find")).toBe(CAPS_MINOR);
    expect(typeMinors.get("remote_file_found")).toBe(CAPS_MINOR);
  });

  it("refuses the ask from a connection that did not say it, and takes it from one that did", () => {
    expect(take("client", [])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", ["remote_folder_list"])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("client", ["remote_file_find"])).toMatchObject({ ok: true, frame: ask });
  });

  it("lets a companion send it only with the capability and remote_any_client", () => {
    expect(DEVICE_ONLY_TYPES.has("remote_file_find")).toBe(false);
    expect(REMOTE_ANY_CLIENT_TYPES.has("remote_file_find")).toBe(true);
    expect(take("companion", ["remote_any_client", "remote_file_find"])).toMatchObject({ ok: true });
    expect(take("companion", ["remote_file_find"])).toMatchObject({ ok: false, code: "device_required" });
  });

  it("lowers the answer to a refusal for a connection that did not say it", () => {
    expect(() => encodeServerFrame(answer as ServerFrame, { minor: PROTOCOL_MINOR, caps: new Set() })).toThrow();
    expect(() => encodeServerFrame(answer as ServerFrame, { minor: PROTOCOL_MINOR, caps: new Set(["remote_file_find"]) })).not.toThrow();
  });
});

describe("the ask", () => {
  it("names a host, one of a run and a session, and a bare file name", () => {
    expect(accepts(ask)).toBe(true);
    const { session: _, ...none } = ask;
    expect(accepts(none)).toBe(false);
    expect(accepts({ ...none, run: RUN })).toBe(true);
    expect(accepts({ ...ask, run: RUN })).toBe(false);
    expect(accepts({ ...ask, path: "/a" })).toBe(false);
  });

  it("refuses a name that is a path, hidden, empty, with a control character or past 255 bytes", () => {
    for (const name of ["", "a/b.md", "..", ".env", "a\\b", "a\nb", "x".repeat(256)]) {
      expect(accepts({ ...ask, name }), JSON.stringify(name)).toBe(false);
    }
    expect(accepts({ ...ask, name: "x".repeat(255) })).toBe(true);
  });
});

describe("the answer", () => {
  it("holds at most 8 absolute paths, newest first, and says what was left and whether it was cut", () => {
    expect(heard(answer)).toBe(true);
    expect(heard({ ...answer, paths: [] })).toBe(true);
    expect(heard({ ...answer, paths: Array.from({ length: 9 }, (_, n) => `/w/${n}/plan.md`) })).toBe(false);
    expect(heard({ ...answer, paths: ["plan.md"] })).toBe(false);
    expect(heard({ ...answer, more: -1 })).toBe(false);
    expect(heard({ ...answer, cut: "no" })).toBe(false);
  });
});
