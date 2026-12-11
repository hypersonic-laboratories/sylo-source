// A Windows PC as a device host (change `windows_host`): the platform `windows`, taken in a `host_hello` only from a connection that said the capability,
// listed in `hosts` only to a client that said it, and left out for any other, as `cloud` is below its minor (rule 888).
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS, CAPS_MINOR } from "./caps.ts";
import { CAP_CLIENT_CHECKS, decodeServerFrame, encodeHostFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, type HostFrame, hostPlatforms, isComputerPlatform, type ServerFrame } from "./frames.ts";

const AT = Date.UTC(2026, 10, 12, 12, 0, 0);
const SAYS = { minor: CAPS_MINOR, caps: new Set(["windows_host"]) };
const SAYS_NOT = { minor: CAPS_MINOR, caps: new Set<string>() };
const hello: HostFrame = {
  type: "host_hello",
  hostId: "pc-AAAAAAAAAAAAAAAA",
  secret: "A".repeat(43),
  platform: "windows",
  label: "Den PC",
  app: "sylo-desktop/0.1.0",
  ops: ["notes_search"],
  state: "ready",
};
const mac = { hostId: "mac-1", platform: "macos", state: "ready", since: AT, linkedAt: AT, label: "Studio Mac" } as const;
const pc = { hostId: "pc-AAAAAAAAAAAAAAAA", platform: "windows", state: "offline", since: AT, linkedAt: AT } as const;
const listed: ServerFrame = { type: "hosts", hosts: [mac, pc] };

describe("the platform windows", () => {
  it("is a named capability, with its words and no minor, advertised, lowered and checked", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.windows_host;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/Windows PC/u);
    expect(ADVERTISED_CAPS).toContain("windows_host");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("windows_host");
    expect(CAP_CLIENT_CHECKS.map(([cap]) => cap)).toContain("windows_host");
    expect(hostPlatforms).toContain("windows");
    expect(hostPlatforms).not.toContain("linux");
  });

  it("takes a host_hello of windows from a connection that said windows_host, and refuses it, closing, from one that didn't", () => {
    const wire = encodeHostFrame(hello);
    expect(receiveClientFrame("host_hello", wire, { role: "host", ...SAYS })).toMatchObject({ ok: true, phase: "open", frame: { platform: "windows" } });
    expect(receiveClientFrame("host_hello", wire, { role: "host", ...SAYS_NOT })).toEqual({ ok: false, code: "invalid_frame", close: true });
    expect(receiveClientFrame("host_hello", wire, { role: "host", minor: 1 })).toEqual({ ok: false, code: "invalid_frame", close: true });
    // The capability gates the platform alone: a Mac's hello is taken whether or not its connection said it.
    const macHello = encodeHostFrame({ ...hello, platform: "macos" });
    expect(receiveClientFrame("host_hello", macHello, { role: "host", ...SAYS_NOT })).toMatchObject({ ok: true, phase: "open" });
    expect(receiveClientFrame("host_hello", macHello, { role: "host", ...SAYS })).toMatchObject({ ok: true, phase: "open" });
  });

  it("lists a Windows PC to a client that said windows_host, and leaves it out of the hosts sent to any other", () => {
    expect(decodeServerFrame(encodeServerFrame(listed, SAYS))).toEqual({ ok: true, frame: listed });
    expect(forCaps(listed, SAYS_NOT.caps)).toEqual({ type: "hosts", hosts: [mac] });
    expect(decodeServerFrame(encodeServerFrame(listed, SAYS_NOT))).toEqual({ ok: true, frame: { type: "hosts", hosts: [mac] } });
    expect(decodeServerFrame(encodeServerFrame(listed, 1))).toEqual({ ok: true, frame: { type: "hosts", hosts: [mac] } });
    // A list with no PC in it goes as it is, the same frame.
    const macs: ServerFrame = { type: "hosts", hosts: [mac] };
    expect(forCaps(macs, SAYS_NOT.caps)).toBe(macs);
    const other: ServerFrame = { type: "pong" };
    expect(forCaps(other, SAYS_NOT.caps)).toBe(other);
  });

  it("is one of the person's computers, as macos is; the person's Chrome, the box's code host and a word no build knows are none", () => {
    expect(["macos", "windows"].filter(isComputerPlatform)).toEqual(["macos", "windows"]);
    expect(["chrome", "cloud", "linux", "", "Windows"].filter(isComputerPlatform)).toEqual([]);
  });
});
