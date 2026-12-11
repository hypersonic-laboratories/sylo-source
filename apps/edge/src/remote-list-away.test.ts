// The computers a list leaves out (client protocol, rule 844, capability `remote_list_away`): a linked computer whose sessions are not in the list is named in `away`,
// `offline` when it is not connected and `no_answer` when it is connected and its listing did not come, so a device can keep its sessions. A computer that answered is not
// named, and a connection that does not say the capability is sent the list as it was.
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { CODE_OPS } from "./remote-fake-host.ts";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const sessions = [{ session: SESSION, folder: FOLDER, first: "x", state: "waiting" as const, minutes: 1 }];
const listed = (frame: ServerFrame) => frame as Extract<ServerFrame, { type: "remote_sessions" }>;

describe("a list with a computer away", () => {
  it("names a computer that is not connected as offline, and lists the sessions of the ones that are", async () => {
    const r = await rig({ sessions });
    await r.addHost("mac-2", { sessions: [{ session: "0a1b2c3d-0000-4000-8000-000000000002", folder: FOLDER, first: "y", state: "waiting", minutes: 1 }] });
    r.hosts.closed(HOST);
    const list = listed(await r.ask({ type: "remote_list", requestId: "rq-list" }));
    expect(list.away).toEqual([{ hostId: HOST, why: "offline" }]);
    expect(list.sessions.map((each) => each.hostId)).toEqual(["mac-2"]);
  });

  it("names a computer that is connected and did not list its sessions as no_answer", async () => {
    const r = await rig({ sessions });
    const real = r.hosts.callOn.bind(r.hosts);
    vi.spyOn(r.hosts, "callOn").mockImplementation(async (hostId, work, call, options, first) => {
      if (call.op === "code_sessions") {
        throw new Error("no answer");
      }
      return real(hostId, work, call, options, first);
    });
    const list = listed(await r.ask({ type: "remote_list", requestId: "rq-list" }));
    expect(list.away).toEqual([{ hostId: HOST, why: "no_answer" }]);
    expect(list.sessions).toEqual([]);
  });

  it("names no computer that answered, and no computer that cannot list sessions at all", async () => {
    const r = await rig({ sessions });
    expect(listed(await r.ask({ type: "remote_list", requestId: "rq-list" }))).not.toHaveProperty("away");
    const old = await rig({ sessions, ops: CODE_OPS.filter((op) => op !== "code_sessions") });
    expect(listed(await old.ask({ type: "remote_list", requestId: "rq-list" }))).not.toHaveProperty("away");
  });

  it("reaches only a connection that says the capability: without it the frame is the list as it was", async () => {
    const r = await rig({ sessions });
    r.hosts.closed(HOST);
    const frame = await r.ask({ type: "remote_list", requestId: "rq-list" });
    const Speaks = { minor: PROTOCOL_MINOR, caps: new Set(["remote_list_away"]) };
    const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
    expect(JSON.parse(encodeServerFrame(frame, Speaks))).toMatchObject({ away: [{ hostId: HOST, why: "offline" }] });
    const old = JSON.parse(encodeServerFrame(frame, Not)) as Record<string, unknown>;
    expect(old).not.toHaveProperty("away");
    expect(old).toMatchObject({ type: "remote_sessions", requestId: "rq-list", sessions: [] });
  });
});
