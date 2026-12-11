// The kept device opened while the app boots (./early-open.ts): a launch with no kept sign-in makes nothing, a kept one reopens once.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Credential } from "../auth/credentials.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { CurrentDevice } from "./current-device.ts";
import { dropEarlyOpen, earlyDeps, startEarlyOpen, takeEarlyOpen } from "./early-open.ts";
import { fakeKeys } from "./test-keys.ts";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const SESSION: Credential = { kind: "session", session: "c2Vzc2lvbg", user: "user-1" };

afterEach(() => {
  dropEarlyOpen();
});

/** A device the fake reopen hands back, with its close watched. */
function fakeDevice() {
  const close = vi.fn();
  return { device: { close, custody: () => undefined } as unknown as AppDevice, close };
}

describe("the early open", () => {
  it("a launch with no kept session reads only", async () => {
    for (const credential of [undefined, { kind: "dev", token: "t".repeat(32) } as Credential]) {
      const reopen = vi.fn(async () => undefined);
      startEarlyOpen("staging", { readCredential: async () => credential, reopen });
      expect(await takeEarlyOpen("staging")).toBeUndefined();
      expect(reopen).not.toHaveBeenCalled();
      dropEarlyOpen();
    }
  });

  it("a read that fails opens nothing and never rejects", async () => {
    const reopen = vi.fn(async () => undefined);
    startEarlyOpen("staging", {
      readCredential: async () => {
        throw new Error("refused");
      },
      reopen,
    });
    expect(await takeEarlyOpen("staging")).toBeUndefined();
    expect(reopen).not.toHaveBeenCalled();
  });

  it("a kept session with no kept device makes nothing", async () => {
    const store = memoryStore();
    const set = vi.spyOn(store, "set");
    const remove = vi.spyOn(store, "delete");
    const keys = fakeKeys();
    const deps = earlyDeps(async () => store, "staging", { crypto, keys });
    startEarlyOpen("staging", { ...deps, readCredential: async () => SESSION });
    expect(await takeEarlyOpen("staging")).toBeUndefined();
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(keys.made.size).toBe(0);
  });

  it("a kept session with a kept device reopens it", async () => {
    const store = memoryStore();
    const keys = fakeKeys();
    const made = await AppDevice.open(store, "staging", { crypto, keys });
    const deps = earlyDeps(async () => store, "staging", { crypto, keys });
    startEarlyOpen("staging", { ...deps, readCredential: async () => SESSION });
    const opened = await takeEarlyOpen("staging");
    expect(opened?.id).toEqual(made.id);
  });

  it("starts before anything asks", async () => {
    const readCredential = vi.fn(async () => SESSION);
    const { device } = fakeDevice();
    const reopen = vi.fn(async () => device);
    startEarlyOpen("staging", { readCredential, reopen });
    expect(readCredential).toHaveBeenCalledTimes(1);
    expect(reopen).not.toHaveBeenCalled();
    await Promise.resolve();
    await Promise.resolve();
    expect(reopen).toHaveBeenCalledTimes(1);
    await takeEarlyOpen("staging");
  });

  it("is taken once, and a second start does nothing", async () => {
    const { device } = fakeDevice();
    const first = vi.fn(async () => SESSION);
    startEarlyOpen("staging", { readCredential: first, reopen: async () => device });
    startEarlyOpen("staging", { readCredential: vi.fn(async () => SESSION), reopen: async () => undefined });
    expect(first).toHaveBeenCalledTimes(1);
    expect(await takeEarlyOpen("staging")).toBe(device);
    expect(takeEarlyOpen("staging")).toBeUndefined();
  });

  it("closes the device when taken for another environment", async () => {
    const { device, close } = fakeDevice();
    startEarlyOpen("staging", { readCredential: async () => SESSION, reopen: async () => device });
    expect(takeEarlyOpen("local")).toBeUndefined();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it("closes the device it opened when dropped", async () => {
    const { device, close } = fakeDevice();
    startEarlyOpen("staging", { readCredential: async () => SESSION, reopen: async () => device });
    dropEarlyOpen();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(takeEarlyOpen("staging")).toBeUndefined();
  });

  it("a drop before the first open closes the device, and the device opens once on its own", async () => {
    const { device, close } = fakeDevice();
    const own = fakeDevice();
    startEarlyOpen("staging", { readCredential: async () => SESSION, reopen: async () => device });
    const open = vi.fn(async () => own.device);
    const current = new CurrentDevice({ open, early: () => takeEarlyOpen("staging"), move: async () => ({ kind: "none" }) as never });
    dropEarlyOpen();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(await current.open()).toBe(own.device);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("a kept record that no longer opens is left as it is", async () => {
    const store = memoryStore();
    await AppDevice.open(store, "staging", { crypto, keys: fakeKeys() });
    const set = vi.spyOn(store, "set");
    const remove = vi.spyOn(store, "delete");
    // the record is kept, but the phone's keys are not the ones that made it
    const deps = earlyDeps(async () => store, "staging", { crypto, keys: fakeKeys() });
    expect(await deps.reopen().catch(() => undefined)).toBeUndefined();
    expect(set).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("the default deps come from earlyDeps and never name AppDevice.open", () => {
    const source = fs
      .readFileSync(new URL("./early-open.ts", import.meta.url), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*") && !line.trimStart().startsWith("/**"))
      .join("\n");
    expect(source).not.toMatch(/AppDevice\.open\b/);
    expect(source).toMatch(/function defaultDeps\([^)]*\)[^{]*\{\s*return earlyDeps\(/);
  });
});
