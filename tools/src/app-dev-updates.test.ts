import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Sylo Dev's release build takes its JavaScript updates from a server of its own (app.config.ts: SYLO_DEV_UPDATES_URL): the address is
// Sylo Dev's alone and https alone, and without it Sylo Dev has no updates at all.
const APP = join(fileURLToPath(new URL("../../", import.meta.url)), "apps/app");
const EXPO_CLI = join(APP, "node_modules/expo/bin/cli");
const SERVER = "https://updates.example.com/ota/manifest";

function updates(env: Readonly<Record<string, string>>): { url?: string; enabled?: boolean; fallbackToCacheTimeout?: number } {
  return full(env).updates;
}

function full(env: Readonly<Record<string, string>>): {
  updates: { url?: string; enabled?: boolean; fallbackToCacheTimeout?: number; requestHeaders?: Record<string, string> };
  runtimeVersion?: unknown;
} {
  const result = spawnSync(process.execPath, [EXPO_CLI, "config", "--type", "public", "--json"], {
    cwd: APP,
    encoding: "utf8",
    env: {
      ...process.env,
      SYLO_APP_PROFILE: "",
      SYLO_APP_VARIANT: "",
      SYLO_APP_OWNER: "",
      SYLO_APP_UPDATE_CHANNEL: "",
      SYLO_DEV_UPDATES_URL: "",
      EXPO_NO_DOTENV: "1",
      EXPO_NO_TELEMETRY: "1",
      ...env,
    },
  });
  if (result.status !== 0) {
    throw new Error(`expo config failed: ${result.stderr}`);
  }
  return JSON.parse(result.stdout) as {
    updates: { url?: string; enabled?: boolean; fallbackToCacheTimeout?: number; requestHeaders?: Record<string, string> };
    runtimeVersion?: unknown;
  };
}

describe("Sylo Dev's updates", () => {
  it("come from the server it was built with, and never wait for it at launch", () => {
    const config = updates({ SYLO_APP_VARIANT: "dev", SYLO_DEV_UPDATES_URL: SERVER });
    expect(config.url).toBe(SERVER);
    expect(config.fallbackToCacheTimeout).toBe(0);
  });

  it.each([
    ["no server", {}],
    ["a server over plain http", { SYLO_DEV_UPDATES_URL: "http://updates.example.com/ota/manifest" }],
    ["an address with a space", { SYLO_DEV_UPDATES_URL: "https://updates.example.com/ota manifest" }],
  ])("are off with %s", (_, env) => {
    expect(updates({ SYLO_APP_VARIANT: "dev", ...env })).toEqual({ enabled: false });
  });

  it("are not offered to the default build", () => {
    expect(updates({ SYLO_DEV_UPDATES_URL: SERVER })).toEqual({ enabled: false });
  }, 30_000);

  it("are not offered to the staging build", () => {
    expect(updates({ SYLO_APP_PROFILE: "staging", SYLO_DEV_UPDATES_URL: SERVER }).url).toMatch(/^https:\/\/u\.expo\.dev\//);
  }, 30_000);

  it("are off with a user in the address", () => {
    expect(updates({ SYLO_APP_VARIANT: "dev", SYLO_DEV_UPDATES_URL: "https://me@updates.example.com/ota" })).toEqual({ enabled: false });
  }, 30_000);
});

describe("a person's own build's updates", () => {
  it("come from EAS's update server on the dev channel, with a fingerprint runtime version, so an `eas update` on dev reaches it", () => {
    const config = full({ SYLO_APP_VARIANT: "owner", SYLO_APP_OWNER: "dev" });
    expect(config.updates.url).toMatch(/^https:\/\/u\.expo\.dev\//);
    expect(config.updates.requestHeaders).toEqual({ "expo-channel-name": "dev" });
    expect(config.runtimeVersion).toEqual({ policy: "fingerprint" });
  }, 30_000);

  it("follows the channel the build named, defaulting to dev, and stays off for a build with no owner", () => {
    expect(full({ SYLO_APP_VARIANT: "owner", SYLO_APP_OWNER: "ada", SYLO_APP_UPDATE_CHANNEL: "ada-1" }).updates.requestHeaders).toEqual({
      "expo-channel-name": "ada-1",
    });
    expect(full({ SYLO_APP_VARIANT: "owner", SYLO_APP_OWNER: "ada" }).updates.requestHeaders).toEqual({ "expo-channel-name": "dev" });
    expect(full({}).updates).toEqual({ enabled: false });
  }, 30_000);
});
