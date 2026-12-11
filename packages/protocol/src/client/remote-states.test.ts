// Remote's states (capabilities remote_readiness, remote_elsewhere, remote_grant, host_readiness): the frames carry them to a connection that speaks the capability, a
// connection that does not is sent the frame it always read, and each capability's frames are refused from a connection that did not say it.
import { describe, expect, it } from "vitest";
import { encodeServerFrame, receiveClientFrame } from "./codec.ts";
import {
  CAP_LOWERINGS,
  forCaps,
  hostFrameSchema,
  hostStatusFrameSchema,
  PROTOCOL_MINOR,
  remoteReadinessWords,
  type ServerFrame,
  serverFrameSchema,
  toHostFrameSchema,
} from "./frames.ts";

const Speaks = (...caps: string[]) => ({ minor: PROTOCOL_MINOR, caps: new Set(caps) });
const AT = Date.UTC(2026, 10, 12, 12, 0, 0);
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const decoded = (wire: string) => {
  const { v: _v, ...frame } = JSON.parse(wire) as { v: number };
  return frame;
};

const online = {
  hostId: "host-1",
  platform: "macos",
  state: "ready",
  since: AT,
  linkedAt: AT,
  label: "Bison",
  remote: { state: "limit", until: "2026-11-12T13:00:00.000Z" },
} as const;
const asleep = { hostId: "host-2", platform: "macos", state: "offline", since: AT, linkedAt: AT, away: "asleep" } as const;
const hosts = { type: "hosts", hosts: [online, asleep] } as ServerFrame;

describe("remote_readiness", () => {
  it("lists the readiness words once, for the app and the edge", () => {
    expect(remoteReadinessWords).toEqual([
      "remote_off",
      "update_sylo",
      "no_claude",
      "needs_setup",
      "signed_out",
      "no_login",
      "out_of_credits",
      "account",
      "limit",
      "needs_access",
      "ready",
    ]);
  });

  it("carries remote and away to a connection that speaks it, and lowers both away from one that does not", () => {
    expect(serverFrameSchema.safeParse(hosts).success).toBe(true);
    expect(JSON.parse(encodeServerFrame(hosts, Speaks("remote_readiness")))).toMatchObject({ hosts: [{ remote: online.remote }, { away: "asleep" }] });
    const old = decoded(encodeServerFrame(hosts, Speaks()));
    expect(JSON.stringify(old)).not.toMatch(/"remote"|"away"/u);
    expect(serverFrameSchema.safeParse(old).success).toBe(true);
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_readiness")).toBe(true);
  });

  it("sends asleep in a remote_sessions list as offline to a connection without it", () => {
    const list = {
      type: "remote_sessions",
      requestId: "rq-1",
      sessions: [],
      away: [
        { hostId: "host-1", why: "asleep" },
        { hostId: "host-2", why: "no_answer" },
      ],
    } as ServerFrame;
    expect(serverFrameSchema.safeParse(list).success).toBe(true);
    expect(JSON.parse(encodeServerFrame(list, Speaks("remote_readiness", "remote_list_away")))).toMatchObject({
      away: [{ why: "asleep" }, { why: "no_answer" }],
    });
    expect(JSON.parse(encodeServerFrame(list, Speaks("remote_list_away")))).toMatchObject({
      away: [
        { hostId: "host-1", why: "offline" },
        { hostId: "host-2", why: "no_answer" },
      ],
    });
    expect(forCaps(list, new Set(["remote_readiness", "remote_list_away"]))).toEqual(list);
  });

  it("holds remote to an online computer, away to an offline one, and a time to the usage limit", () => {
    const listed = (host: object) => serverFrameSchema.safeParse({ type: "hosts", hosts: [host] }).success;
    expect(listed({ ...asleep, remote: { state: "ready" } })).toBe(false);
    expect(listed({ ...online, away: "asleep" })).toBe(false);
    expect(listed({ ...online, remote: { state: "ready", until: "2026-11-12T13:00:00.000Z" } })).toBe(false);
    expect(listed({ ...online, remote: { state: "limit", until: AT } })).toBe(false);
    expect(listed({ ...online, remote: { state: "limit", until: "tomorrow" } })).toBe(false);
    expect(listed({ ...online, remote: { state: "not_a_word" } })).toBe(false);
    expect(listed({ ...asleep, away: "dozing" })).toBe(false);
  });

  it("takes remote and away in a host_status only from a host that said host_readiness", () => {
    const status = { v: 1, type: "host_status", state: "ready", remote: { state: "ready" } };
    expect(hostStatusFrameSchema.safeParse({ type: "host_status", state: "ready", away: "asleep" }).success).toBe(true);
    expect(hostFrameSchema.safeParse({ type: "host_status", state: "ready", remote: { state: "bogus" } }).success).toBe(false);
    const take = (frame: object, caps: string[]) =>
      receiveClientFrame("open", JSON.stringify(frame), { role: "host", minor: PROTOCOL_MINOR, caps: new Set(caps) });
    expect(take(status, ["host_readiness"])).toMatchObject({ ok: true });
    expect(take(status, [])).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(take({ v: 1, type: "host_status", state: "ready", away: "asleep" }, [])).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(take({ v: 1, type: "host_status", state: "ready" }, [])).toMatchObject({ ok: true });
  });
});

describe("host_readiness", () => {
  it("lets a host's welcome below the closed minors name capabilities only when it said host_readiness", () => {
    const welcome = (caps: string[]) => serverFrameSchema.safeParse({ type: "welcome", minor: 1, latestSeq: 0, caps }).success;
    expect(welcome(["host_readiness"])).toBe(true);
    expect(welcome(["data_plane", "host_readiness"])).toBe(true);
    expect(welcome(["data_plane"])).toBe(false);
  });
});

describe("remote_elsewhere", () => {
  const entry = { hostId: "host-1", session: SESSION, folder: "~/proj", title: "Fix", state: "ended", at: AT };
  const list = (elsewhere: object) => ({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...entry, elsewhere }] }) as ServerFrame;

  it("carries the program to a connection that speaks it, and drops the member for one that does not", () => {
    expect(serverFrameSchema.safeParse(list({ program: "claude_app" })).success).toBe(true);
    expect(serverFrameSchema.safeParse(list({})).success).toBe(true);
    expect(serverFrameSchema.safeParse(list({ program: "vim" })).success).toBe(false);
    expect(JSON.parse(encodeServerFrame(list({ program: "ide" }), Speaks("remote_elsewhere")))).toMatchObject({
      sessions: [{ elsewhere: { program: "ide" } }],
    });
    const old = decoded(encodeServerFrame(list({ program: "ide" }), Speaks()));
    expect(JSON.stringify(old)).not.toContain("elsewhere");
    expect(serverFrameSchema.safeParse(old).success).toBe(true);
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_elsewhere")).toBe(true);
  });
});

describe("remote_deliver", () => {
  const entry = { hostId: "host-1", session: SESSION, folder: "~/proj", title: "Fix", state: "ended", at: AT, elsewhere: { program: "rs" } };
  const list = (deliver: unknown) => ({ type: "remote_sessions", requestId: "rq-1", sessions: [{ ...entry, deliver }] }) as ServerFrame;

  it("carries deliver to a connection that speaks it, and leaves the read-only elsewhere for one that does not", () => {
    expect(serverFrameSchema.safeParse(list(true)).success).toBe(true);
    expect(serverFrameSchema.safeParse(list(false)).success).toBe(false);
    expect(JSON.parse(encodeServerFrame(list(true), Speaks("remote_deliver", "remote_elsewhere")))).toMatchObject({
      sessions: [{ deliver: true, elsewhere: { program: "rs" } }],
    });
    const old = decoded(encodeServerFrame(list(true), Speaks("remote_elsewhere")));
    expect(JSON.stringify(old)).not.toContain("deliver");
    expect(old).toMatchObject({ sessions: [{ elsewhere: { program: "rs" } }] });
    expect(serverFrameSchema.safeParse(old).success).toBe(true);
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_deliver")).toBe(true);
  });
});

describe("remote_grant", () => {
  const appsFrame = (stands?: object) =>
    ({
      type: "apps",
      saved: [],
      at: AT,
      apps: [
        { app: "chat", place: "tab" },
        { app: "remote", place: "tab", ...(stands === undefined ? {} : { grant: stands }) },
      ],
    }) as ServerFrame;
  const grant = { on: true, seq: 4, signer: "dev-1" };

  it("tells the grant that stands on the Remote entry, and drops it for a connection that does not speak it", () => {
    expect(serverFrameSchema.safeParse(appsFrame(grant)).success).toBe(true);
    expect(JSON.parse(encodeServerFrame(appsFrame(grant), Speaks("remote_grant")))).toMatchObject({ apps: [{}, { app: "remote", grant }] });
    const old = decoded(encodeServerFrame(appsFrame(grant), Speaks()));
    expect(JSON.stringify(old)).not.toContain("grant");
    expect(serverFrameSchema.safeParse(old).success).toBe(true);
    expect(CAP_LOWERINGS.some(([cap]) => cap === "remote_grant")).toBe(true);
  });

  it("holds the grant to the Remote entry, a positive sequence and no more members", () => {
    expect(serverFrameSchema.safeParse({ ...appsFrame(), apps: [{ app: "chat", place: "tab", grant }] }).success).toBe(false);
    expect(serverFrameSchema.safeParse(appsFrame({ ...grant, seq: 0 })).success).toBe(false);
    expect(serverFrameSchema.safeParse(appsFrame({ ...grant, bundle: "x" })).success).toBe(false);
  });

  it("takes remote_grant_set only from a full device that said remote_grant, and hands a host remote_grant", () => {
    const set = { v: 1, type: "remote_grant_set", grant: "AAAA" };
    const take = (role: "client" | "companion", caps: string[]) =>
      receiveClientFrame("open", JSON.stringify(set), { role, minor: PROTOCOL_MINOR, caps: new Set(caps) });
    expect(take("client", ["remote_grant"])).toMatchObject({ ok: true });
    expect(take("client", [])).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(take("companion", ["remote_grant", "remote_any_client"])).toMatchObject({ ok: false, code: "device_required" });
    expect(
      receiveClientFrame("open", JSON.stringify({ ...set, grant: "not base64url!" }), {
        role: "client",
        minor: PROTOCOL_MINOR,
        caps: new Set(["remote_grant"]),
      }),
    ).toMatchObject({
      ok: false,
    });
    expect(toHostFrameSchema.safeParse({ type: "remote_grant", grant: "AAAA" }).success).toBe(true);
    expect(toHostFrameSchema.safeParse({ type: "remote_grant", grant: "" }).success).toBe(false);
  });
});
