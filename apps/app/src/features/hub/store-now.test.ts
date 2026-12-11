import { afterEach, describe, expect, it, vi } from "vitest";

// device storage that outlives a module reset, as a phone's does between launches
const disk = vi.hoisted(() => new Map<string, string | boolean>());
vi.mock("react-native-mmkv", () => ({
  createMMKV: () => ({
    getString: (key: string) => (typeof disk.get(key) === "string" ? disk.get(key) : undefined),
    getBoolean: (key: string) => (typeof disk.get(key) === "boolean" ? disk.get(key) : undefined),
    set: (key: string, value: string | boolean) => disk.set(key, value),
  }),
}));

async function launch(env: Record<string, string | undefined>): Promise<boolean> {
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  vi.resetModules();
  return (await import("./store-now")).runsInStoreBuild();
}

afterEach(() => {
  vi.unstubAllEnvs();
  disk.clear();
});

describe("a store build, across launches", () => {
  it("is still one when an update, which carries no marker, runs in a build made without eas-ship.sh", async () => {
    expect(await launch({ EXPO_PUBLIC_SYLO_STORE: "1", EXPO_PUBLIC_SYLO_BUILD_PROFILE: undefined })).toBe(true);
    expect(await launch({ EXPO_PUBLIC_SYLO_STORE: undefined, EXPO_PUBLIC_SYLO_BUILD_PROFILE: undefined })).toBe(true);
  });

  it("is not one before any launch of a store build's own bundle", async () => {
    expect(await launch({ EXPO_PUBLIC_SYLO_STORE: undefined, EXPO_PUBLIC_SYLO_BUILD_PROFILE: undefined })).toBe(false);
  });

  it("stops being one when a staging build's own bundle says what it is", async () => {
    expect(await launch({ EXPO_PUBLIC_SYLO_STORE: "1" })).toBe(true);
    expect(await launch({ EXPO_PUBLIC_SYLO_STORE: undefined, EXPO_PUBLIC_SYLO_BUILD_PROFILE: "staging" })).toBe(false);
    expect(await launch({ EXPO_PUBLIC_SYLO_STORE: undefined, EXPO_PUBLIC_SYLO_BUILD_PROFILE: undefined })).toBe(false);
  });
});
