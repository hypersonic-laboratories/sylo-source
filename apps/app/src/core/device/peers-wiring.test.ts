// The one switch for the account's card and line (`RELEASE.peers`), as it reaches this device (this-device.ts) and the session
// (session/owner.ts): off, nothing takes a line, nothing is looked at or published, and no `peers` scope is named, so every act
// is made as it was before; on, a phone does all three and a computer only reads the line, to say what it can't do.
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";
import { memoryStore } from "../platform/device-store.ts";
import { thisDevice } from "./this-device.ts";

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, AppState: { currentState: "active" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));

const ORIGIN = "https://api.example.com";
const token = async (): Promise<string> => "token";

// the app's sources are read without Node's types: its built-ins are taken as the tests of this folder take them
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { readFileSync } = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const source = (path: string): string => readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");

describe("the switch off", () => {
  it.each([{}, { peers: false }, { lockOut: true }])("with %j: no act is given a way to take the line", (options) => {
    const device = thisDevice(memoryStore(), "staging", ORIGIN, options);
    expect(device.line(token)).toBeUndefined();
    expect(device.devices(token, "https://edge.example.com")).not.toHaveProperty("takeLine");
  });

  it("nothing is fetched for it when the device is asked for", async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
    const device = thisDevice(memoryStore(), "staging", ORIGIN, { fetch });
    device.line(token);
    device.devices(token, "https://edge.example.com");
    expect(fetch.mock.calls.filter(([url]) => String(url).includes("/v1/people/"))).toEqual([]);
  });
});

describe("the switch on", () => {
  it("every act that may move the line is given the way to take it", () => {
    const device = thisDevice(memoryStore(), "staging", ORIGIN, { peers: true });
    expect(device.line(token)).toBeTypeOf("function");
    expect(device.devices(token, "https://edge.example.com")?.takeLine).toBeTypeOf("function");
  });

  it("with no backend there is none", () => {
    expect(thisDevice(memoryStore(), "staging", undefined, { peers: true }).line(token)).toBeUndefined();
  });
});

describe("the wiring, as written", () => {
  const device = source("./this-device.ts");
  const bridge = source("../../session/owner.ts");

  it("the session passes the release switch, and nothing else turns it on", () => {
    expect(bridge.match(/peers: RELEASE\.peers/g) ?? []).toHaveLength(1);
    expect(bridge).toContain("device?.line(backendToken)");
    // the app's sources name the option in one more place only: the device, which reads it
    expect(bridge.match(/\bpeers:/g) ?? []).toHaveLength(1);
  });

  it("the device reads, looks and names peers only under the option, and looks and names only on a phone", () => {
    // each use of what reads or publishes sits behind the option
    expect(device).toMatch(/options\.peers === true \? \(device, lockOut\) => takeLine\(/);
    expect(device).toMatch(/options\.peers === true && signsLine\s*\?\s*\{\s*peers: true,\s*publish:/);
    expect(device.match(/\btakeLine\(\{/g) ?? []).toHaveLength(1);
    expect(device.match(/\bpublishRecord\(/g) ?? []).toHaveLength(1);
    expect(device.match(/\breadOwnRecord\(/g) ?? []).toHaveLength(1);
    const joinLine = device.slice(device.indexOf("joinLine:") - 200, device.indexOf("joinLine:"));
    expect(joinLine).toContain("options.peers === true");
    expect(device).toContain('const signsLine = placeOf(platform) === "phone";');
  });
});
