// The desktop window's way to its native side, against a stand-in for it: the crypto core's instances served by the WebAssembly module's own
// calls, as the app's native instance answers the same tapes, and this computer's keys by Node's P-256 keys (test-keys.ts), each reached
// through the scheme's routes and the window's commands exactly as the app answers them (apps/desktop/src-tauri/src/native.rs, device.rs).
import { type Environment, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import { openCrypto } from "../device/crypto.ts";
import type { KeyLevel, PlatformKeys } from "../device/key-store.ts";
import { platformKeys } from "../device/platform-keys.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { memoryStore } from "../platform/device-store.ts";
import {
  DEVICE_COMMANDS,
  DesktopKeyError,
  type DeviceInvoke,
  type Door,
  desktopKeys,
  nativeInstances,
  requestDoor,
  type SyncRequest,
  schemeBase,
} from "./native-door.ts";
import { windowNative } from "./native-window.ts";

// The install's pin as the app's pin state gives it to the web's opener (core/server/install-pin.ts): none, unless a test pins the window.
const install = vi.hoisted(() => ({ keyId: undefined as string | undefined }));
vi.mock("../server/install-pin.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../server/install-pin.ts")>()),
  installedPin: async () => (install.keyId === undefined ? undefined : { keyId: install.keyId }),
}));

/** Whether `bytes` holds `part` anywhere. */
function contains(bytes: Uint8Array, part: Uint8Array): boolean {
  for (let start = 0; start + part.length <= bytes.length; start += 1) {
    if (part.every((byte, index) => bytes[start + index] === byte)) {
      return true;
    }
  }
  return false;
}

interface RawExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  input(length: number): number;
  call(): number;
  output(): number;
  outputLength(): number;
  clear(): void;
  dropAll(): void;
}

const module = await loadModule();

/** An instance of the core as the app's native one answers: the same tapes in, the status and output tape out. */
function rawInstance(): (tape: Uint8Array) => { status: number; output: Uint8Array } {
  // biome-ignore lint/style/useNamingConvention: the WebAssembly API's own names.
  const api = (globalThis as unknown as { WebAssembly: { Instance: new (module: object, imports: object) => { exports: object } } }).WebAssembly;
  let memory: ArrayBuffer | undefined;
  const random = (pointer: number, length: number): void => {
    globalThis.crypto.getRandomValues(new Uint8Array(memory ?? new ArrayBuffer(0), pointer, length));
  };
  const exports = new api.Instance(module, { sylo: { random } }).exports as RawExports;
  memory = exports.memory.buffer;
  return (tape) => {
    const pointer = exports.input(tape.length);
    new Uint8Array(exports.memory.buffer, pointer, tape.length).set(tape);
    memory = exports.memory.buffer;
    const status = exports.call();
    const output = new Uint8Array(exports.memory.buffer, exports.output(), exports.outputLength()).slice();
    exports.clear();
    return { status, output };
  };
}

/** The app's native side, stood in for: what it was asked, and its keys. */
interface Native {
  readonly door: Door;
  readonly invoke: DeviceInvoke;
  readonly asked: string[];
  readonly lockOpens: readonly Readonly<Record<string, unknown>>[];
  readonly instances: Map<number, (tape: Uint8Array) => { status: number; output: Uint8Array }>;
  readonly keys: PlatformKeys;
}

type Run = (tape: Uint8Array) => { status: number; output: Uint8Array };
type Hold = ReturnType<NonNullable<PlatformKeys["hold"]>>;
type Answered = { readonly status: number; readonly text: string };

const answered = (members: Record<string, unknown>): Answered => ({ status: 200, text: JSON.stringify({ ok: true, ...members }) });
const listed = (bytes: Uint8Array | undefined) => (bytes === undefined ? null : Array.from(bytes));

/** The scheme's crypto routes, as the app answers them; undefined for any other path. */
function cryptoRoute(instances: Map<number, Run>, made: () => number, path: string, body: Uint8Array | string): Answered | undefined {
  if (path === "crypto/make") {
    const number = made();
    instances.set(number, rawInstance());
    return { status: 200, text: JSON.stringify({ instance: number }) };
  }
  if (path.startsWith("crypto/end/")) {
    instances.delete(Number(path.slice("crypto/end/".length)));
    return answered({});
  }
  if (path.startsWith("crypto/import/")) {
    // The app's own read of a file the person picked: stood in for by an answer that says what it was asked.
    const [instance, token] = path.slice("crypto/import/".length).split("/");
    return instances.has(Number(instance)) && typeof body !== "string"
      ? { status: 200, text: `0${encodeBase64url(new Uint8Array([Number(token)]))}` }
      : { status: 400, text: "" };
  }
  if (!path.startsWith("crypto/call/")) {
    return undefined;
  }
  const run = instances.get(Number(path.slice("crypto/call/".length)));
  if (run === undefined || typeof body === "string") {
    return { status: 400, text: "" };
  }
  const ran = run(body);
  return { status: 200, text: `${ran.status}${encodeBase64url(ran.output)}` };
}

/** The purpose each `keys/hold_begin` named, in order. */
const beganFor: (string | undefined)[] = [];

/** The scheme's keys routes, as the app answers them, over `keys`. */
function keysRoute(keys: PlatformKeys, holds: Map<number, Hold>, made: () => number, fallback: boolean | undefined, path: string, body: string): Answered {
  const given = JSON.parse(body === "" ? "{}" : body) as Record<string, unknown>;
  const field = (name: string): string => String(given[name]);
  const bytes = (name: string): Uint8Array => decodeBase64url(field(name)) ?? new Uint8Array();
  switch (path) {
    case "keys/public":
      return answered({ publicKey: listed(keys.publicKey(field("alias"))) });
    case "keys/sign_now":
      return answered({ signature: listed(keys.signNow(field("alias"), bytes("message"))) });
    case "keys/remove":
      keys.remove(field("alias"));
      return answered({});
    case "keys/store":
      keys.store(field("name"), bytes("bytes"));
      return answered({});
    case "keys/load":
      return answered({ bytes: listed(keys.load(field("name"))) });
    case "keys/erase":
      keys.erase(field("name"));
      return answered({});
    case "keys/biometrics":
      return answered({ biometrics: keys.biometrics() });
    case "keys/software_fallback":
      return answered({ softwareFallback: fallback ?? keys.softwareFallback() });
    case "keys/legacy":
      return answered({ legacy: keys.legacy?.() === true });
    case "keys/asks_person":
      return answered({ asksPerson: true });
    case "keys/user_verified":
      return answered({ userVerified: keys.userVerified?.(field("alias")) === true });
    case "keys/hold_begin": {
      const handle = made();
      holds.set(handle, keys.hold?.(field("prompt")));
      beganFor.push(typeof given.purpose === "string" ? given.purpose : undefined);
      return answered({ handle });
    }
    case "keys/hold_end":
      holds.get(Number(given.handle))?.end();
      return answered({});
    default:
      return { status: 404, text: "" };
  }
}

function native(keys: PlatformKeys = fakeKeys(), options: { softwareFallback?: boolean } = {}): Native {
  const instances = new Map<number, Run>();
  const asked: string[] = [];
  const holds = new Map<number, Hold>();
  const lockOpens: Readonly<Record<string, unknown>>[] = [];
  let next = 0;
  const made = () => {
    next += 1;
    return next;
  };
  const door: Door = (path, body) => {
    asked.push(path);
    const crypto = cryptoRoute(instances, made, path, body);
    if (crypto !== undefined) {
      return crypto;
    }
    try {
      return keysRoute(keys, holds, made, options.softwareFallback, path, typeof body === "string" ? body : "");
    } catch {
      return { status: 200, text: JSON.stringify({ ok: false, code: "ERR_KEY_FAILURE", status: "sec:-25300" }) };
    }
  };
  const signed = (outcome: Awaited<ReturnType<PlatformKeys["sign"]>>) =>
    outcome.ok ? { ok: true, signature: Array.from(outcome.signature) } : { ok: false, code: `ERR_${outcome.reason.toUpperCase()}` };
  const text = (args: Readonly<Record<string, unknown>>, name: string): string => String(args[name]);
  const bytes = (args: Readonly<Record<string, unknown>>, name: string): Uint8Array => Uint8Array.from(args[name] as number[]);
  const invoke: DeviceInvoke = async (command, args) => {
    asked.push(command);
    switch (command) {
      case "keys_generate": {
        const generated = await keys.generate(text(args, "alias"), text(args, "purpose") as never);
        return { ok: true, publicKey: Array.from(generated.publicKey), level: generated.level };
      }
      case "keys_sign":
        return signed(await keys.sign(text(args, "alias"), bytes(args, "message"), text(args, "prompt")));
      case "keys_hold_sign": {
        const hold = holds.get(Number(args.hold));
        const [alias, message] = [text(args, "alias"), bytes(args, "message")];
        return signed(await (hold === undefined ? keys.sign(alias, message, text(args, "prompt")) : hold.sign(alias, message)));
      }
      case "keys_agree":
        return { ok: true, shared: Array.from(await keys.agree(text(args, "alias"), bytes(args, "point"))) };
      case "crypto_card_pay":
        return { ok: true, status: 2, output: encodeBase64url(new Uint8Array()) };
      case "crypto_import_pick":
        return { ok: true, token: 4 };
      case "lock_open":
        lockOpens.push(args);
        return { ok: true, bytes: [5, 6] };
      case "lock_keep":
      case "lock_forget":
      case "crypto_import_erase":
      case "link_open":
      case "window_server":
        return { ok: true };
    }
  };
  return { door, invoke, asked, instances, keys, lockOpens };
}

/** A computer whose keys come back at `level`, as fakeKeys makes them otherwise. */
function at(level: KeyLevel, keys = fakeKeys({ biometrics: "unavailable" })): PlatformKeys {
  return { ...keys, generate: async (alias, purpose) => ({ ...(await keys.generate(alias, purpose)), level }) };
}

describe("the window's way to its native side", () => {
  it("names exactly the commands the app's device capability grants", () => {
    expect(DEVICE_COMMANDS).toEqual([
      "keys_generate",
      "keys_sign",
      "keys_hold_sign",
      "keys_agree",
      "lock_keep",
      "lock_open",
      "lock_forget",
      "crypto_card_pay",
      "crypto_import_pick",
      "crypto_import_erase",
      "link_open",
      "window_server",
    ]);
    expect(schemeBase("https:")).toBe("https://sylo.localhost/");
    expect(schemeBase("tauri:")).toBe("sylo://localhost/");
  });

  it("asks synchronously, a POST to the app's scheme, and reads the answer's text", () => {
    const made: { method: string; url: string; async: boolean; body?: Uint8Array | string }[] = [];
    const door = requestDoor(() => {
      const request: SyncRequest & { status: number; responseText: string } = {
        status: 200,
        responseText: "0AA",
        open: (method, url, async) => made.push({ method, url, async }),
        send: (body) => {
          const last = made.at(-1);
          if (last !== undefined) {
            last.body = body;
          }
        },
      };
      return request;
    }, "sylo://localhost/");
    expect(door("crypto/call/3", Uint8Array.of(1, 2))).toEqual({ status: 200, text: "0AA" });
    expect(made).toEqual([{ method: "POST", url: "sylo://localhost/crypto/call/3", async: false, body: Uint8Array.of(1, 2) }]);
  });

  it("runs the crypto core in the app's own instances, which the page holds only by number", () => {
    const side = native();
    const crypto = SyloCrypto.fromNative(nativeInstances(side.door, side.invoke), { environment: "staging" });
    const device = crypto.createDevDevice();
    const genesis = device.genesis({ at: 1_800_000_000_000, epochs: [{ scope: "core", epoch: 1, from: 1_800_000_000_000 }] });
    expect(genesis.ok).toBe(true);
    expect(side.asked.filter((path) => path === "crypto/make")).toHaveLength(1);
    expect(side.asked.every((path) => /^crypto\/(make|call\/1)$/.test(path))).toBe(true);
    crypto.renew();
    expect(side.instances.has(1)).toBe(false);
    expect(side.instances.has(2)).toBe(true);
  });

  it("imports a picked file by the pick's number alone, so the page never names a path", () => {
    const side = native();
    const instance = nativeInstances(side.door, side.invoke)();
    expect(instance.importLogins).toBeDefined();
    expect(instance.importLogins?.("12", Uint8Array.of(1))).toEqual({ status: 0, output: Uint8Array.of(12) });
    expect(side.asked).toEqual(["crypto/make", "crypto/import/1/12"]);
    for (const path of ["/etc/passwd", "../../etc/passwd", "file:///etc/passwd", "1/2", "0", "01", "-1", "1e3", "", " 1", "1 ", "9".repeat(21)]) {
      expect(() => instance.importLogins?.(path, Uint8Array.of(1)), path).toThrow("no such pick");
    }
    expect(side.asked).toEqual(["crypto/make", "crypto/import/1/12"]);
    instance.end();
    expect(() => instance.importLogins?.("12", Uint8Array.of(1))).toThrow("refused the import");
  });

  it("ends the app's instance when a call through it fails, as a trap ends a WebAssembly one", () => {
    const side = native();
    const refusing: Door = (path, body) => (path.startsWith("crypto/call/") ? { status: 400, text: "" } : side.door(path, body));
    expect(() => SyloCrypto.fromNative(nativeInstances(refusing, side.invoke), { environment: "staging" })).toThrow("a call failed inside the instance");
    expect(side.asked).toEqual(["crypto/make", "crypto/end/1"]);
    expect(side.instances.size).toBe(0);
  });

  it("hands this computer's keys to the device code, which makes its device in them", async () => {
    const side = native(at("secure-enclave", fakeKeys({ biometrics: "available" })));
    const keys = desktopKeys(side.door, side.invoke);
    const crypto = (environment: Environment) => Promise.resolve(SyloCrypto.fromNative(nativeInstances(side.door, side.invoke), { environment }));
    const device = await AppDevice.open(memoryStore(), "staging", { crypto, keys });
    expect(device.custody().keys).toEqual({ kind: "platform", level: "secure-enclave" });
    const entry = device.account();
    expect(entry).toBeDefined();
    expect(side.asked).toContain("keys_generate");
    expect(side.asked).toContain("keys/store");
  });

  it("reads whether the passcode key is of the class passkey from the keeper alone, and anything but true is false", async () => {
    const fake = fakeKeys({ userVerified: true });
    await fake.generate("sylo.t.passcode", "passcode");
    await fake.generate("sylo.t.background", "background");
    const side = native(fake);
    const keys = desktopKeys(side.door, side.invoke);
    expect(keys.userVerified?.("sylo.t.passcode")).toBe(true);
    expect(keys.userVerified?.("sylo.t.background")).toBe(false);
    expect(side.asked).toEqual(["keys/user_verified", "keys/user_verified"]);
    const plain = native(fakeKeys());
    expect(desktopKeys(plain.door, plain.invoke).userVerified?.("sylo.t.passcode")).toBe(false);
  });

  it("says whether keys from before the system's key store are still kept in files beneath it", () => {
    for (const legacy of [true, false]) {
      const side = native(fakeKeys({ legacy }));
      expect(desktopKeys(side.door, side.invoke).legacy?.()).toBe(legacy);
      expect(side.asked).toEqual(["keys/legacy"]);
    }
  });

  it("marks a device whose keys this computer keeps in software soft, and a development build's dev", async () => {
    for (const [softwareFallback, marker] of [
      [false, "soft"],
      [true, "dev"],
    ] as const) {
      const side = native(at("software"), { softwareFallback });
      const keys = desktopKeys(side.door, side.invoke);
      const made: SyloCrypto[] = [];
      const crypto = (environment: Environment) => {
        const opened = SyloCrypto.fromNative(nativeInstances(side.door, side.invoke), { environment });
        made.push(opened);
        return Promise.resolve(opened);
      };
      const device = await AppDevice.open(memoryStore(), "staging", { crypto, keys });
      const opened = made[0]?.openChain({ heads: [device.genesis], pinned: null });
      expect(opened?.ok).toBe(true);
      const entries = opened?.ok === true ? opened.chain.last().devices : [];
      expect(entries.map((entry) => ({ soft: entry.soft, dev: entry.dev }))).toEqual([{ soft: marker === "soft", dev: marker === "dev" }]);
    }
  });

  it("gives a presence check's outcome as the device code takes it, never a thrown error", async () => {
    const side = native(fakeKeys({ checks: ["cancelled", "unavailable", "invalidated"] }));
    const keys = desktopKeys(side.door, side.invoke);
    await keys.generate("sylo.t.passcode", "passcode");
    const message = Uint8Array.of(1, 2, 3);
    expect(await keys.sign("sylo.t.passcode", message, "Confirm it's you")).toEqual({ ok: false, reason: "cancelled" });
    expect(await keys.sign("sylo.t.passcode", message, "Confirm it's you")).toEqual({ ok: false, reason: "unavailable" });
    expect(await keys.sign("sylo.t.passcode", message, "Confirm it's you")).toEqual({ ok: false, reason: "invalidated" });
    expect((await keys.sign("sylo.t.passcode", message, "Confirm it's you")).ok).toBe(true);
    const hold = keys.hold?.("Confirm it's you");
    expect(hold).toBeDefined();
    expect((await hold?.sign("sylo.t.passcode", message))?.ok).toBe(true);
    hold?.end();
    expect(side.asked).toContain("keys/hold_end");
  });

  it("makes a hold for the one purpose the page names, and none otherwise", () => {
    const side = native(fakeKeys({ biometrics: "unavailable" }));
    const keys = desktopKeys(side.door, side.invoke);
    beganFor.length = 0;
    keys.hold?.("Confirm it's you", "locked-answer");
    keys.hold?.("Confirm it's you");
    expect(beganFor).toEqual(["locked-answer", undefined]);
  });

  it("opens the Locked copy under a hold, naming the hold's handle, so the same check signs the statement", async () => {
    const side = native(fakeKeys({ biometrics: "unavailable" }));
    const keys = desktopKeys(side.door, side.invoke);
    const hold = keys.hold?.("Confirm it's you");
    expect(await hold?.openLock?.("sylo.t.passcode", "Open")).toEqual({ ok: true, bytes: new Uint8Array([5, 6]) });
    expect(side.lockOpens).toEqual([{ alias: "sylo.t.passcode", prompt: "Open", hold: 1 }]);
    // no presence key named: nothing is asked
    expect(await hold?.openLock?.(undefined, "Open")).toEqual({ ok: false, reason: "none" });
    expect(side.lockOpens).toHaveLength(1);
  });

  it("says what the app refused with the phone module's code, and checks every answer's shape", async () => {
    const side = native();
    const keys = desktopKeys(side.door, side.invoke);
    expect(() => keys.signNow("sylo.none", Uint8Array.of(1))).toThrow(DesktopKeyError);
    try {
      keys.signNow("sylo.none", Uint8Array.of(1));
    } catch (error) {
      expect((error as DesktopKeyError).code).toBe("ERR_KEY_FAILURE");
      expect((error as Error).message).toBe("the key operation failed: sec:-25300");
    }
    const lying = desktopKeys(side.door, async () => ({ ok: true, publicKey: [1, 2, 3], level: "secure-enclave" }));
    await expect(lying.generate("sylo.t.background", "background")).rejects.toThrow("the bytes it owes");
    const unknownLevel = desktopKeys(side.door, async () => ({ ok: true, publicKey: Array(65).fill(4), level: "strongbox" }));
    await expect(unknownLevel.generate("sylo.t.background", "background")).rejects.toThrow("no level");
    expect(keys.marksSoftware).toBe(true);
    expect(keys.publicKey("sylo.none")).toBeUndefined();
    expect(keys.load("sylo.vault.none")).toBeUndefined();
  });

  describe("in the desktop app's window", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /** The window as Tauri makes it: its `invoke`, and synchronous requests the app's scheme answers. */
    function inTheWindow(side: Native, protocol: string): string[] {
      const urls: string[] = [];
      class Request implements SyncRequest {
        status = 0;
        responseText = "";
        #url = "";
        open(_method: "POST", url: string): void {
          this.#url = url;
          urls.push(url);
        }
        send(body: Uint8Array | string): void {
          const answer = side.door(this.#url.replace(schemeBase(protocol), ""), body);
          this.status = answer.status;
          this.responseText = answer.text;
        }
      }
      vi.stubGlobal("__TAURI_INTERNALS__", { invoke: side.invoke });
      vi.stubGlobal("XMLHttpRequest", Request);
      vi.stubGlobal("location", { protocol });
      return urls;
    }

    it("opens the app's crypto core and this computer's keys, never the page's own", async () => {
      const side = native();
      const urls = inTheWindow(side, "tauri:");
      const crypto = await openCrypto("staging");
      expect(crypto.createDevDevice()).toBeDefined();
      expect(urls[0]).toBe("sylo://localhost/crypto/make");
      expect(platformKeys()?.marksSoftware).toBe(true);
    });

    it("asks the app over https where the window is served so, as on Windows", () => {
      const side = native();
      const urls = inTheWindow(side, "https:");
      windowNative()?.door("crypto/make", "");
      expect(urls).toEqual(["https://sylo.localhost/crypto/make"]);
    });

    /** The window over `side`, keeping a copy of each call's tape the page sends the app's instances. */
    function watchedCalls(side: Native): Uint8Array[] {
      const calls: Uint8Array[] = [];
      const door: Door = (path, body) => {
        if (path.startsWith("crypto/call/") && typeof body !== "string") {
          calls.push(body.slice());
        }
        return side.door(path, body);
      };
      inTheWindow({ ...side, door }, "https:");
      return calls;
    }

    // Breaks if the window's opener makes its instances as a browser tab's, naming no server: a pinned window's core would take a cloud account's chain
    // or kept device, and the proof gate and the connection's proofs would hold nothing (crypto objects spec, rules 367 and 369).
    it("names a pinned window's server to the app's instance, with the connection proofs' wiring, as a phone's opener does", async () => {
      const keyId = "Kq3vX9-fT2_mZ8yLpW4nR7sB1cD5eH0jA6gU-oVxYiQ";
      install.keyId = keyId;
      try {
        const calls = watchedCalls(native());
        const crypto = await openCrypto("staging");
        expect(crypto.server).toEqual(decodeBase64url(keyId));
        // its calls are `version`, then `instance.init` with the key id's 32 bytes and `activations: "proven"`
        const init = calls[1] ?? new Uint8Array();
        expect(contains(init, new TextEncoder().encode("instance.init"))).toBe(true);
        expect(contains(init, decodeBase64url(keyId) ?? new Uint8Array([0]))).toBe(true);
        expect(contains(init, new TextEncoder().encode("proven"))).toBe(true);
      } finally {
        install.keyId = undefined;
      }
    });

    it("makes a window's instance with no pin exactly as before: its environment alone", async () => {
      const calls = watchedCalls(native());
      const crypto = await openCrypto("staging");
      expect(crypto.server).toBeUndefined();
      const init = calls[1] ?? new Uint8Array();
      expect(contains(init, new TextEncoder().encode("instance.init"))).toBe(true);
      expect(contains(init, new TextEncoder().encode("server"))).toBe(false);
      expect(contains(init, new TextEncoder().encode("activations"))).toBe(false);
    });

    it("refuses and drops an instance that doesn't name the pinned server back", async () => {
      install.keyId = "Kq3vX9-fT2_mZ8yLpW4nR7sB1cD5eH0jA6gU-oVxYiQ";
      try {
        inTheWindow(native(), "https:");
        const dropAll = vi.fn();
        vi.spyOn(SyloCrypto, "fromNative").mockReturnValue({ server: undefined, dropAll } as unknown as SyloCrypto);
        await expect(openCrypto("staging")).rejects.toMatchObject({ name: "CryptoUnavailable", reason: "no_build" });
        expect(dropAll).toHaveBeenCalled();
      } finally {
        install.keyId = undefined;
        vi.restoreAllMocks();
      }
    });

    it("says the core didn't start when the app refuses to make an instance", async () => {
      const side = native();
      inTheWindow({ ...side, door: () => ({ status: 403, text: "" }) }, "tauri:");
      await expect(openCrypto("staging")).rejects.toMatchObject({ name: "CryptoUnavailable", reason: "load" });
    });
  });

  it("has no native side outside the window: a browser tab keeps its own core and no platform keys", () => {
    expect(windowNative()).toBeUndefined();
    expect(platformKeys()).toBeUndefined();
  });
});
