import { afterEach, describe, expect, it, vi } from "vitest";

import { hubEnvironment } from "./seeds";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL | string, encoding: "utf8"): string };
// A `.seed` is the JSON the build ships as an asset (metro.config.js): Node reads it as that JSON, so the reader's own require runs without an asset registry.
const Module = node.getBuiltinModule("node:module") as {
  _extensions: Record<string, (module: { exports: unknown }, filename: string) => void>;
};
Module._extensions[".seed"] = (module, filename) => {
  module.exports = JSON.parse(fs.readFileSync(filename, "utf8"));
};

// the app's alias is not the node tests', and there is no device storage: the crypto the Hub would open is never reached in these
const openCrypto = vi.hoisted(() => vi.fn(() => Promise.reject(new Error("the crypto core is not here"))));
vi.mock("@/core/device/crypto", () => ({ openCrypto }));
vi.mock("react-native-mmkv", () => ({
  createMMKV: () => {
    throw new Error("no storage in a test");
  },
}));
// the live reading drives the chat and keeps its floor in storage: neither is here in a node test
vi.mock("@/state/storage", () => ({ kv: { getString: () => undefined, set: () => undefined } }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
// no asset registry in a node test: the required seed file is already parsed here, so its text is all the reader needs
vi.mock("./seed-text", () => ({ seedText: async (module: unknown) => JSON.stringify(module) }));

afterEach(() => {
  openCrypto.mockClear();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the environment whose Hub a build reads", () => {
  it("is staging's in a staging or local build", () => {
    expect(hubEnvironment("staging")).toBe("staging");
    expect(hubEnvironment("local")).toBe("staging");
  });

  it("is production's in a production build, and none where the build names no environment", () => {
    expect(hubEnvironment("production")).toBe("production");
    expect(hubEnvironment(undefined)).toBeUndefined();
    expect(hubEnvironment("")).toBeUndefined();
  });

  it("opens the crypto in a staging build: the cases below could come back different", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", undefined);
    vi.resetModules();
    const { openHub } = await import("./use-hub");
    expect(await openHub()).toEqual({ status: "unavailable" });
    expect(openCrypto).toHaveBeenCalledTimes(1);
  });

  it("opens the crypto in a production build, with production's seed", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "production");
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", undefined);
    vi.resetModules();
    const { openHub } = await import("./use-hub");
    expect(await openHub()).toEqual({ status: "unavailable" });
    expect(openCrypto).toHaveBeenCalledTimes(1);
  });

  it("bundles each seed only under a test of the build's own environment, which the bundler folds to a constant", () => {
    // Metro drops a branch whose test is a constant once EXPO_PUBLIC_SYLO_ENV is inlined; a runtime value in the outer test (the `env` argument) keeps the
    // branch, and with it the other environment's seed, in every build.
    const lines = fs.readFileSync(new URL("./seeds.ts", import.meta.url), "utf8").split("\n");
    const requires = lines.flatMap((line, at) => (/require\("\.\/seed\/(production|staging)\.seed"\)/u.test(line) ? [at] : []));
    expect(requires).toHaveLength(2);
    for (const at of requires) {
      const outer = lines
        .slice(0, at)
        .reverse()
        .find((line) => line.startsWith("  if ("));
      expect(outer, lines[at]).toMatch(
        /^ {2}if \(process\.env\.EXPO_PUBLIC_SYLO_ENV === "[a-z]+"( \|\| process\.env\.EXPO_PUBLIC_SYLO_ENV === "[a-z]+")*\) \{$/u,
      );
    }
  });

  it("carries each environment's own seed and no other's", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "production");
    vi.resetModules();
    const production = await import("./seeds");
    expect((await production.loadSeed("production")).env).toBe("production");
    await expect(production.loadSeed("staging")).rejects.toThrow("no Hub seed in this build for staging");
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    vi.resetModules();
    const staging = await import("./seeds");
    expect((await staging.loadSeed("staging")).env).toBe("staging");
    await expect(staging.loadSeed("production")).rejects.toThrow("no Hub seed in this build for production");
  });

  it("opens the crypto in a store build as in any other", async () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", "1");
    vi.resetModules();
    const { openHub } = await import("./use-hub");
    expect(await openHub()).toEqual({ status: "unavailable" });
    expect(openCrypto).toHaveBeenCalledTimes(1);
  });
});
