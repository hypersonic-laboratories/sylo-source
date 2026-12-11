// A host says which computer it runs on (client protocol, rules 825 and 826): `machine` on `host_hello` and in `hosts`, taken from minor 84, left off
// below it, and listed for an offline host too.
import { describe, expect, it } from "vitest";
import { decodeHostFrame, decodeServerFrame, encodeHostFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { CODEC_MINOR, forMinor, HOST_MACHINE_MINOR, type HostFrame, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 9, 20, 12, 0, 0);
const hello: HostFrame = {
  type: "host_hello",
  hostId: "mac-1",
  secret: "A".repeat(43),
  platform: "macos",
  label: "Studio Mac",
  app: "sylo-mac/0.1.0",
  ops: ["status"],
  state: "ready",
  machine: "machine-1",
};
const listed: ServerFrame = {
  type: "hosts",
  hosts: [
    { hostId: "mac-1", platform: "macos", state: "ready", since: AT, linkedAt: AT, label: "Studio Mac", machine: "machine-1" },
    { hostId: "chrome-1", platform: "chrome", state: "offline", since: AT, linkedAt: AT, machine: "machine-1" },
    { hostId: "mac-2", platform: "macos", state: "offline", since: AT, linkedAt: AT },
  ],
};

describe("the minor of a host's computer", () => {
  it("is 84, with the protocol and the session at it or later, and the codec reading and writing as far", () => {
    expect(HOST_MACHINE_MINOR).toBe(84);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(HOST_MACHINE_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(HOST_MACHINE_MINOR);
  });
});

describe("machine on host_hello", () => {
  it("round-trips, and is absent as it always was", () => {
    expect(decodeHostFrame(encodeHostFrame(hello))).toEqual({ ok: true, frame: hello });
    const { machine: _, ...plain } = hello;
    expect(decodeHostFrame(encodeHostFrame(plain))).toEqual({ ok: true, frame: plain });
  });

  it("is refused empty, longer than an id, or with a character an id has not", () => {
    for (const machine of ["", "m".repeat(65), "not an id!", 7]) {
      expect(decodeHostFrame(JSON.stringify({ v: 1, ...hello, machine })).ok).toBe(false);
    }
  });

  it("is taken from a host connection of minor 84 and refused on one below, which never defined it", () => {
    const wire = JSON.stringify({ v: 1, ...hello });
    expect(receiveClientFrame("host_hello", wire, { role: "host", minor: HOST_MACHINE_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("host_hello", wire, { role: "host", minor: HOST_MACHINE_MINOR - 1 })).toMatchObject({ ok: false, code: "invalid_frame" });
    const { machine: _, ...plain } = hello;
    expect(receiveClientFrame("host_hello", JSON.stringify({ v: 1, ...plain }), { role: "host", minor: 1 })).toMatchObject({ ok: true });
  });
});

describe("machine in hosts", () => {
  it("round-trips for a host that is online and for one that is offline", () => {
    expect(decodeServerFrame(encodeServerFrame(listed))).toEqual({ ok: true, frame: listed });
  });

  it("is refused when it is not an id", () => {
    const bad = (machine: unknown) =>
      decodeServerFrame(JSON.stringify({ v: 1, ...listed, hosts: [{ ...(listed.type === "hosts" ? listed.hosts[0] : {}), machine }] })).ok;
    expect(bad("")).toBe(false);
    expect(bad("m".repeat(65))).toBe(false);
    expect(bad("two words")).toBe(false);
  });

  it("is left off for a connection below minor 84, whose client would refuse it, and every other member stays", () => {
    const older = forMinor(listed, HOST_MACHINE_MINOR - 1);
    expect(JSON.stringify(older)).not.toContain("machine");
    expect(older).toEqual({
      type: "hosts",
      hosts: [
        { hostId: "mac-1", platform: "macos", state: "ready", since: AT, linkedAt: AT, label: "Studio Mac" },
        { hostId: "chrome-1", platform: "chrome", state: "offline", since: AT, linkedAt: AT },
        { hostId: "mac-2", platform: "macos", state: "offline", since: AT, linkedAt: AT },
      ],
    });
    expect(decodeServerFrame(encodeServerFrame(listed, HOST_MACHINE_MINOR - 1))).toMatchObject({ ok: true });
    expect(forMinor(listed, HOST_MACHINE_MINOR)).toEqual(listed);
    const none: ServerFrame = { type: "hosts", hosts: [] };
    expect(forMinor(none, 1)).toBe(none);
  });

  it("is held by the session as it came", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "c-1" });
    chat.connected();
    for (const frame of [
      { type: "welcome", minor: HOST_MACHINE_MINOR, latestSeq: 0, serverMinor: HOST_MACHINE_MINOR },
      { type: "presence", state: "idle", since: AT },
      listed,
    ] as const) {
      chat.received(encodeServerFrame(frame));
    }
    expect(chat.hosts.map((host) => host.machine)).toEqual(["machine-1", "machine-1", undefined]);
  });
});
