// The box's code host (client protocol, rules 887 and 888): the platform `cloud`, taken from minor 94 in `hosts` and `host_hello`, left out of
// `hosts` below it and refused in a `host_hello` below it; and the app's session, which speaks 95 but tells no screen of the platform until they know it.
import { describe, expect, it } from "vitest";
import { decodeServerFrame, encodeHostFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { CLOUD_HOST_MINOR, CODEC_MINOR, forMinor, type HostFrame, hostPlatforms, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 9, 25, 12, 0, 0);
const hello: HostFrame = {
  type: "host_hello",
  hostId: "box-AAAAAAAAAAAAAAAA",
  secret: "A".repeat(43),
  platform: "cloud",
  label: "Your Sylo's computer",
  app: "sylo-box/0.0.0",
  ops: ["code_status", "code_run"],
  state: "ready",
};
const listed: ServerFrame = {
  type: "hosts",
  hosts: [
    { hostId: "mac-1", platform: "macos", state: "ready", since: AT, linkedAt: AT, label: "Studio Mac" },
    { hostId: "box-AAAAAAAAAAAAAAAA", platform: "cloud", state: "offline", since: AT, linkedAt: AT },
  ],
};

describe("the platform cloud", () => {
  it("is 94, with the codec reading and writing as far as the protocol, which a later minor holds", () => {
    expect(CLOUD_HOST_MINOR).toBe(94);
    expect(hostPlatforms).toContain("cloud");
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(CLOUD_HOST_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    expect(SESSION_MINOR).toBe(PROTOCOL_MINOR);
  });

  it("lists the box's host to a connection of minor 94, and leaves it out below", () => {
    expect(decodeServerFrame(encodeServerFrame(listed, CLOUD_HOST_MINOR))).toEqual({ ok: true, frame: listed });
    const older = forMinor(listed, CLOUD_HOST_MINOR - 1);
    expect(older).toEqual({ type: "hosts", hosts: [listed.type === "hosts" ? listed.hosts[0] : undefined] });
    expect(decodeServerFrame(encodeServerFrame(listed, CLOUD_HOST_MINOR - 1))).toEqual({ ok: true, frame: older });
    // A list with no box's host is the same at every minor.
    const macs: ServerFrame = { type: "hosts", hosts: listed.type === "hosts" ? [listed.hosts[0]].flatMap((host) => host ?? []) : [] };
    expect(forMinor(macs, CLOUD_HOST_MINOR - 1)).toBe(macs);
  });

  it("takes a host_hello of cloud on a host connection of minor 94, and refuses it below as a platform that connection doesn't define", () => {
    const wire = encodeHostFrame(hello);
    expect(receiveClientFrame("host_hello", wire, { role: "host", minor: CLOUD_HOST_MINOR })).toMatchObject({ ok: true, phase: "open" });
    expect(receiveClientFrame("host_hello", wire, { role: "host", minor: CLOUD_HOST_MINOR - 1 })).toMatchObject({ ok: false, code: "invalid_frame" });
    const mac = encodeHostFrame({ ...hello, platform: "macos" });
    expect(receiveClientFrame("host_hello", mac, { role: "host", minor: CLOUD_HOST_MINOR - 1 })).toMatchObject({ ok: true, phase: "open" });
  });
});
