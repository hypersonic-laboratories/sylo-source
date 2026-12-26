// The one switch for the account's card and line (`RELEASE.peers`), as it reaches this device (this-device.ts) and the session
// (session/owner.ts): off, nothing takes a line, nothing is looked at or published, and no `peers` scope is named, so every act
// is made as it was before; on, a phone does all three and a computer only reads the line, to say what it can't do.
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";
import { memoryStore } from "../platform/device-store.ts";
import { looksHere, thisDevice } from "./this-device.ts";

// what the app runs on, which a test may change: a phone, or the desktop app's window (`web` at the window's own address)
const platform = vi.hoisted(() => ({ OS: "ios" }));
// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: platform, AppState: { currentState: "active" } }));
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

describe("the desktop app on the computer that hosts the person's Sylo, where the build offers a lock-out there", () => {
  const reader = { account: () => new Uint8Array(32).fill(4), checkLine: () => ({ ok: false as const, code: "unused" }) };
  // the line can't be read here: what the taker says it would have signed on is what its stand-in carries
  const fetch = async (): Promise<Response> => Response.json({ error: "unavailable" }, { status: 503 });
  /** Whether a line taken on the Mac app's window, for a lock-out or another act, is one this device signs statements on. */
  const signsHere = async (options: { readonly lockOutAtHome?: boolean }, lockOut: boolean): Promise<boolean | undefined> => {
    platform.OS = "web";
    vi.stubGlobal("location", { protocol: "tauri:", hostname: "localhost" });
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    try {
      const taker = thisDevice(memoryStore(), "staging", ORIGIN, { peers: true, lockOut: true, fetch, ...options }).line(token);
      const taken = await taker?.(reader, lockOut);
      if (taken === undefined) {
        return undefined;
      }
      return taken.ok ? taken.line.here : taken.plain.here;
    } finally {
      platform.OS = "ios";
      vi.unstubAllGlobals();
    }
  };

  it("signs the lock-out's handoff there, and no other act's", async () => {
    expect(await signsHere({ lockOutAtHome: true }, true)).toBe(true);
    expect(await signsHere({ lockOutAtHome: true }, false)).toBe(false);
  });

  it("signs nothing where the build doesn't offer it there", async () => {
    expect(await signsHere({}, true)).toBe(false);
    expect(await signsHere({ lockOutAtHome: false }, true)).toBe(false);
  });

  it("runs no card look of its own: only for the card its own lock-out owes, and only while it is the home", () => {
    const home = vi.fn(() => true);
    // the home computer, the build offering it there, and no rotation owing a card: no look, so nothing is published or signed
    expect(looksHere(false, false, home)).toBe(false);
    expect(home).not.toHaveBeenCalled();
    // its own lock-out owes the card: the look runs, on the home alone
    expect(looksHere(false, true, home)).toBe(true);
    expect(looksHere(false, true, () => false)).toBe(false);
    // a phone looks as it always has
    expect(looksHere(true, false, () => false)).toBe(true);
  });

  it("is told to the device list as the build's switch", () => {
    expect(thisDevice(memoryStore(), "staging", ORIGIN, { lockOut: true, lockOutAtHome: true }).devices(token, "https://edge.example.com")).toMatchObject({
      offersLockOut: true,
      offersLockOutAtHome: true,
    });
    expect(thisDevice(memoryStore(), "staging", ORIGIN, { lockOut: true }).devices(token, "https://edge.example.com")).toMatchObject({
      offersLockOutAtHome: false,
    });
  });
});

describe("the wiring, as written", () => {
  const device = source("./this-device.ts");
  const bridge = source("../../session/owner.ts");

  it("the session passes the release switch, and nothing else turns it on", () => {
    expect(bridge.match(/peers: RELEASE\.peers/g) ?? []).toHaveLength(1);
    expect(bridge).toContain("device?.line(backendToken)");
    expect(bridge.match(/talkKeys: RELEASE\.talkKeys/g) ?? []).toHaveLength(1);
    // the app's sources name the option in one more place only: the device, which reads it
    expect(bridge.match(/\bpeers:/g) ?? []).toHaveLength(1);
    // the contact pins and the lists at the Sylo go under the same switch: the keeper, the lists' client, and the device's source for it
    expect(bridge).toContain("startPinKeeper({ keeps: RELEASE.peers,");
    expect(bridge).toContain("RELEASE.peers && !isCompanion && chat !== undefined ? new ContactsClient(chat)");
  });

  it("the device reads, looks and names peers only under the option, and looks and names only on a phone", () => {
    // each use of what reads or publishes sits behind the option
    expect(device).toMatch(/options\.peers === true\s*\?\s*\(device, lockOut\) =>\s*takeLine\(/);
    expect(device).toMatch(/options\.peers === true && \(signsLine \|\| signsAtHome\)\s*\?\s*\{\s*peers: signsLine,\s*publish:/);
    // the chat's sub-intents name `peers` on a phone alone: a computer, the home included, never turns it on
    expect(device).not.toMatch(/\bpeers: true,\s*publish:/);
    expect(device.match(/\bpeers: (?!boolean)[^,\n]+,/g) ?? []).toEqual(["peers: signsLine,"]);
    expect(device.match(/\btakeLine\(\{/g) ?? []).toHaveLength(1);
    expect(device.match(/\bpublishRecord\(/g) ?? []).toHaveLength(1);
    // a join's own line, the record of a person being linked, and the line a chat's card is checked on and the talk card a chat is signed under or
    // sealed to: each in what is given only under the option
    expect(device.match(/\breadOwnRecord\(/g) ?? []).toHaveLength(4);
    const links = device.slice(device.indexOf("links: (backendToken) => {"), device.indexOf("deletion: (backendToken, onDeleted)"));
    expect(links).toMatch(/^links: \(backendToken\) => \{\s*if \(options\.peers !== true \|\| apiOrigin === undefined\) \{\s*return undefined;/);
    expect(links.match(/\breadOwnRecord\(/g) ?? []).toHaveLength(1);
    const chats = device.slice(device.indexOf("chats: (backendToken, edgeOrigin) => {"), device.indexOf("pairing: () =>"));
    expect(chats).toMatch(/^chats: \(backendToken, edgeOrigin\) => \{\s*if \(options\.peers !== true \|\| apiOrigin === undefined\) \{\s*return undefined;/);
    expect(chats.match(/\breadOwnRecord\(/g) ?? []).toHaveLength(2);
    // the pin keeper's source, a contact's record read among it, is given only under the option
    expect(device).toMatch(/pins: \(backendToken\) => \{\s*if \(options\.peers !== true \|\| apiOrigin === undefined\) \{\s*return undefined;/);
    expect(device.match(/\bpinSource\(/g) ?? []).toHaveLength(1);
    const joinLine = device.slice(device.indexOf("joinLine:") - 200, device.indexOf("joinLine:"));
    expect(joinLine).toContain("options.peers === true");
    expect(device).toContain('const signsLine = placeOf(platform) === "phone";');
    // a computer signs only on the computer that hosts, where the build offers a lock-out there, and its look publishes only there
    expect(device).toContain('const signsAtHome = options.lockOutAtHome === true && options.lockOut === true && placeOf(platform) === "desktop";');
    // the computer's look is gated on the owed card, asks for no check, and is owed only by a lock-out's `lookAgain`
    expect(device).toMatch(/if \(!looksHere\(signsLine, isCardOwedAtHome, \(\) => isHome\(device\)\)\) \{/);
    expect(device).toMatch(/mayAsk: \(\) => signsLine && /);
    expect(device.match(/isCardOwedAtHome = /g) ?? []).toHaveLength(3);
    expect(device).toMatch(/lookAgain: \(\) => \{\s*isCardOwedAtHome = signsAtHome;/);
    expect(device).toMatch(/if \(published\.state === "published"\) \{\s*isCardOwedAtHome = false;/);
  });
});
