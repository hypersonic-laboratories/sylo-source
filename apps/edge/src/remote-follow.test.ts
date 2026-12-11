// A followed session's growth, told by the host and passed on by the desk (client protocol rule 844, device-host rules 63 and 65, capability `remote_follow`):
// `remote_moved` goes to the sockets that themselves read that session on that host with `follow`, and to no other, and carries the two ids and nothing else.
import { describe, expect, it, vi } from "vitest";
import { FOLLOW_CALL_MS, FOLLOW_LEASE_MS } from "./remote.ts";
import { CODE_FOLLOW_OP, CODE_OPS } from "./remote-fake-host.ts";
import { HOST, rig, SECRET, SESSION } from "./test-remote.ts";

const OTHER = "0a1b2c3d-0000-4000-8000-000000000002";
const FOLDER = "~/Developer/app";
const sessions = [
  { session: SESSION, folder: FOLDER, first: "x", state: "working", minutes: 1, lines: ["a", "b"] },
  { session: OTHER, folder: FOLDER, first: "y", state: "working", minutes: 1, lines: ["c"] },
] as const;
const FOLLOWS = [...CODE_OPS, CODE_FOLLOW_OP];

let asked = 0;
type Rig = Awaited<ReturnType<typeof rig>>;

/** A rig whose host follows, with its sessions listed (the edge tells of growth only for sessions the host listed). */
async function listedRig(ops: readonly string[] = FOLLOWS): Promise<Rig> {
  const r = await rig({ ops, sessions: [...sessions] });
  await r.ask({ type: "remote_list", requestId: `rq-list-${asked++}` });
  return r;
}

const read = (r: Rig, session: string, device?: string, follow = true) =>
  r.ask({ type: "remote_read", requestId: `rq-read-${asked++}`, hostId: HOST, session, ...(follow ? { follow: true as const } : {}) }, device);

const follows = (r: Rig) => r.fake.calls.filter((call) => call.op === CODE_FOLLOW_OP);

describe("a read with follow", () => {
  it("asks the host to follow beside the read, says follows, and does not ask again for the next minute", async () => {
    const r = await listedRig();
    const first = await read(r, SESSION);
    expect(first).toMatchObject({ type: "remote_lines", follows: true, lines: ["a", "b"] });
    expect(r.fake.calls.map((call) => call.op)).toContain("code_session_read");
    expect(follows(r)).toHaveLength(1);
    expect(follows(r)[0]?.args).toEqual({ session: SESSION });
    // another read, and another device's, inside the minute: the one call stands
    r.now += FOLLOW_CALL_MS - 1;
    expect(await read(r, SESSION)).toMatchObject({ follows: true });
    expect(await read(r, SESSION, "phone")).toMatchObject({ follows: true });
    expect(follows(r)).toHaveLength(1);
    // a minute on, the next read renews it; a session of its own is its own call
    r.now += 1;
    expect(await read(r, SESSION)).toMatchObject({ follows: true });
    expect(follows(r)).toHaveLength(2);
    await read(r, OTHER);
    expect(follows(r)).toHaveLength(3);
  });

  it("asks a host that does not list the op nothing, and says no follows", async () => {
    const r = await listedRig(CODE_OPS);
    // the hosts' core refuses an op a host does not list, so the desk is watched at its own call, not only at the host
    const called = vi.spyOn(r.hosts, "callOn");
    const answer = await read(r, SESSION);
    expect(called.mock.calls.map(([, , call]) => call.op)).toEqual(["code_session_read"]);
    expect(answer).toMatchObject({ type: "remote_lines", lines: ["a", "b"] });
    expect(answer).not.toHaveProperty("follows");
    expect(follows(r)).toHaveLength(0);
    // and a growth it was never told of reaches no one
    await r.told(r.fake.grow(SESSION, "c"));
    expect(r.moved()).toEqual([]);
  });

  it("is not asked for by a read without follow: the host is not asked, and nothing is said", async () => {
    const r = await listedRig();
    const answer = await read(r, SESSION, undefined, false);
    expect(answer).toMatchObject({ type: "remote_lines" });
    expect(answer).not.toHaveProperty("follows");
    expect(follows(r)).toHaveLength(0);
  });
});

describe("a session that grew", () => {
  it("is told, with the host and the session and nothing else, to the socket that followed it", async () => {
    const r = await listedRig();
    await read(r, SESSION);
    await r.told(r.fake.grow(SESSION, "c"));
    expect(r.moved()).toEqual([{ type: "remote_moved", hostId: HOST, session: SESSION }]);
    expect(Object.keys(r.moved()[0] ?? {}).sort()).toEqual(["hostId", "session", "type"]);
  });

  it("is told to the socket that followed it and to no other, not even one that read the same session without follow", async () => {
    const r = await listedRig();
    await read(r, SESSION, "followed");
    await read(r, SESSION, "plain", false);
    await read(r, OTHER, "elsewhere");
    await r.ask({ type: "remote_list", requestId: `rq-list-${asked++}` }, "listed");
    await r.told(r.fake.grow(SESSION, "c"));
    expect(r.moved("followed")).toHaveLength(1);
    expect(r.moved("plain")).toEqual([]);
    expect(r.moved("elsewhere")).toEqual([]);
    expect(r.moved("listed")).toEqual([]);
    expect(r.moved()).toEqual([]);
    expect(r.sent.filter((each) => each.frame.type === "remote_moved")).toHaveLength(1);
  });

  it("is not told to a socket that closed, and the others still are", async () => {
    const r = await listedRig();
    await read(r, SESSION, "gone");
    await read(r, SESSION, "here");
    r.close("gone");
    await r.told(r.fake.grow(SESSION, "c"));
    expect(r.moved("gone")).toEqual([]);
    expect(r.moved("here")).toHaveLength(1);
  });

  it("is not told for a session another computer reports, nor for one the host never listed", async () => {
    const r = await listedRig();
    await read(r, SESSION);
    await read(r, OTHER);
    // a second computer, that lists neither session
    const second = "mac-2";
    expect(await r.hosts.admit(second, SECRET, "macos")).toBe(true);
    r.hosts.connected(second, { state: "ready", ops: FOLLOWS, label: "Other Mac" });
    await r.remote.reported(second, { type: "host_code", session: SESSION, event: "grew" });
    expect(r.moved()).toEqual([]);
    // a computer that lists the same id is a computer the socket did not read it on
    await r.remote.reported(second, { type: "host_code", session: OTHER, event: "grew" });
    expect(r.moved()).toEqual([]);
    // a session no host listed
    await r.remote.reported(HOST, { type: "host_code", session: "0a1b2c3d-0000-4000-8000-0000000000aa", event: "grew" });
    expect(r.moved()).toEqual([]);
    // the computer it was read on still tells it
    await r.remote.reported(HOST, { type: "host_code", session: SESSION, event: "grew" });
    expect(r.moved()).toHaveLength(1);
  });

  it("is not told for a session the host never listed, even to a socket that read it with follow", async () => {
    const r = await rig({ ops: FOLLOWS, sessions: [...sessions] });
    // no list: the host has not said it has the session, though a read of it is answered
    expect(await read(r, SESSION)).toMatchObject({ follows: true });
    await r.told(r.fake.grow(SESSION, "c"));
    expect(r.moved()).toEqual([]);
    await r.ask({ type: "remote_list", requestId: `rq-list-${asked++}` });
    // once it lists it, the socket's earlier follow is told
    await r.told(r.fake.grow(SESSION, "d"));
    expect(r.moved()).toHaveLength(1);
  });

  it("is not told after the minutes a follow lasts without a read, and a read again lengthens it", async () => {
    const r = await listedRig();
    await read(r, SESSION);
    r.now += FOLLOW_LEASE_MS - 1;
    await r.told(r.fake.grow(SESSION, "c"));
    expect(r.moved()).toHaveLength(1);
    await read(r, SESSION);
    r.now += FOLLOW_LEASE_MS - 1;
    await r.told(r.fake.grow(SESSION, "d"));
    expect(r.moved()).toHaveLength(2);
    r.now += 2;
    await r.told(r.fake.grow(SESSION, "e"));
    expect(r.moved()).toHaveLength(2);
  });

  it("is told to no one by a host that was never asked to follow it", async () => {
    const r = await listedRig();
    await read(r, SESSION, undefined, false);
    expect(r.fake.grow(SESSION, "c")).toEqual([]);
    expect(r.moved()).toEqual([]);
  });
});
