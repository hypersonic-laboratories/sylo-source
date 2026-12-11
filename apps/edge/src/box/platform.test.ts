import { afterEach, describe, expect, it, vi } from "vitest";
import { notHere } from "../services/services.ts";
import { dockerBox } from "./docker.ts";
import { containerBox, IMAGE_NAME, INSTANCE } from "./platform.ts";
import { reachBox } from "./reach.ts";

/** Sylo's own browser as the cloud fills it (`Services.ownBrowser`). */
const OWN = { runs: "box" } as const;

const START = "S".repeat(22);
const SECRET = "k".repeat(43);

/** As much of the runtime's container as the adapter calls, recording each call. */
function fakeContainer() {
  const calls: { readonly name: string; readonly args: readonly unknown[] }[] = [];
  const port = (number: number) => ({
    fetch: async (input: string, init?: RequestInit) => {
      calls.push({ name: "fetch", args: [number, input, init] });
      return new Response("ok");
    },
  });
  const container = {
    running: true,
    images: { [IMAGE_NAME]: "registry.example.invalid/acct/box@sha256:cccc" },
    start: (options: unknown) => calls.push({ name: "start", args: [options] }),
    monitor: async () => undefined,
    destroy: async (...args: unknown[]) => {
      calls.push({ name: "destroy", args });
    },
    setInactivityTimeout: async (ms: number) => {
      calls.push({ name: "setInactivityTimeout", args: [ms] });
    },
    getTcpPort: port,
    inspect: async () => ({ image: "registry.example.invalid/acct/box@sha256:cccc", labels: {} }),
  };
  return { container: container as unknown as Container, calls };
}

describe("the container on Cloudflare", () => {
  it("starts the named image on standard-3 with the internet on and the environment given", () => {
    const { container, calls } = fakeContainer();
    const platform = containerBox(container);
    expect(platform.image()).toBe("registry.example.invalid/acct/box@sha256:cccc");
    platform.start({ image: "registry.example.invalid/acct/box@sha256:cccc", env: { TZ: "UTC" } });
    expect(INSTANCE).toBe("standard-3");
    expect(calls).toEqual([
      { name: "start", args: [{ image: "registry.example.invalid/acct/box@sha256:cccc", instance: "standard-3", enableInternet: true, env: { TZ: "UTC" } }] },
    ]);
  });

  it("reaches a port of the box, destroys with no reason (so monitor() resolves), and reads the running image", async () => {
    const { container, calls } = fakeContainer();
    const platform = containerBox(container);
    await platform.fetch(8790, "/sylo", { headers: { authorization: "Bearer x" } });
    await platform.destroy();
    expect(await platform.inspect()).toBe("registry.example.invalid/acct/box@sha256:cccc");
    expect(calls[0]).toEqual({ name: "fetch", args: [8790, "http://box/sylo", { headers: { authorization: "Bearer x" } }] });
    expect(calls[1]).toEqual({ name: "destroy", args: [] });
  });

  it("has no image when the config names none", () => {
    const { container } = fakeContainer();
    (container as unknown as { images: Record<string, string> }).images = {};
    expect(containerBox(container).image()).toBeUndefined();
  });
});

describe("where a box is reached", () => {
  it("takes the object's container wherever there is one", () => {
    const { container } = fakeContainer();
    expect(reachBox(container, { SYLO_ENV: "staging" }, OWN)).toMatchObject({ platform: { kind: "container" } });
  });

  it("calls a missing container on staging and production not there yet, as for an object older than its class's container", () => {
    expect(reachBox(undefined, { SYLO_ENV: "staging" }, OWN)).toEqual({ unavailable: "not_yet" });
    expect(reachBox(undefined, { SYLO_ENV: "production" }, OWN)).toEqual({ unavailable: "not_yet" });
    expect(reachBox(undefined, {}, OWN)).toEqual({ unavailable: "not_configured" });
  });

  it("locally, reaches the box in Docker the developer's config names, and nothing without one", () => {
    expect(reachBox(undefined, { SYLO_ENV: "local" }, OWN)).toEqual({ unavailable: "not_configured" });
    const reach = reachBox(undefined, { SYLO_ENV: "local", BOX_DEV_URL: "http://127.0.0.1:8790", BOX_DEV_START: START, BOX_DEV_SECRET: SECRET }, OWN);
    expect(reach).toMatchObject({ platform: { kind: "docker" } });
  });

  it("reaches none where the place has no browser of Sylo's own, whatever is bound and whatever the deployment says", () => {
    const { container } = fakeContainer();
    const docker = { BOX_DEV_URL: "http://127.0.0.1:8790", BOX_DEV_START: START, BOX_DEV_SECRET: SECRET };
    expect(reachBox(container, { SYLO_ENV: "staging" }, notHere("home"))).toEqual({ unavailable: "home" });
    expect(reachBox(undefined, { SYLO_ENV: "local", ...docker }, notHere("home"))).toEqual({ unavailable: "home" });
    expect(reachBox(container, { SYLO_ENV: "home" }, notHere("not_configured"))).toEqual({ unavailable: "not_configured" });
  });

  it("never reaches a box in Docker outside local", () => {
    const env = { BOX_DEV_URL: "http://127.0.0.1:8790", BOX_DEV_START: START, BOX_DEV_SECRET: SECRET };
    expect(reachBox(undefined, { SYLO_ENV: "staging", ...env }, OWN)).toEqual({ unavailable: "not_yet" });
  });
});

describe("the box in Docker", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses a config that names a box off this machine, or a start or secret of the wrong shape", () => {
    const fine = { BOX_DEV_URL: "http://127.0.0.1:8790", BOX_DEV_START: START, BOX_DEV_SECRET: SECRET };
    expect(dockerBox({})).toBe("not_configured");
    expect(dockerBox({ ...fine, BOX_DEV_URL: "http://192.0.2.10:8790" })).toBe("dev_config_invalid");
    expect(dockerBox({ ...fine, BOX_DEV_URL: "https://127.0.0.1:8790" })).toBe("dev_config_invalid");
    expect(dockerBox({ ...fine, BOX_DEV_URL: "http://127.0.0.1" })).toBe("dev_config_invalid");
    expect(dockerBox({ ...fine, BOX_DEV_URL: "http://127.0.0.1:8790/sylo" })).toBe("dev_config_invalid");
    expect(dockerBox({ ...fine, BOX_DEV_START: "short" })).toBe("dev_config_invalid");
    expect(dockerBox({ ...fine, BOX_DEV_SECRET: `${SECRET}x` })).toBe("dev_config_invalid");
    expect(dockerBox({ ...fine, BOX_DEV_NEKO_URL: "http://example.com:8780" })).toBe("dev_config_invalid");
    expect(dockerBox(fine)).not.toBeTypeOf("string");
  });

  it("takes the runner's start and secret, sends the broker's port and neko's to their published addresses, and starts and stops nothing", async () => {
    const sent: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      sent.push(String(input));
      return new Response(null, { status: 400 });
    });
    const platform = dockerBox({ BOX_DEV_URL: "http://localhost:18790", BOX_DEV_START: START, BOX_DEV_SECRET: SECRET });
    if (typeof platform === "string") {
      throw new Error(platform);
    }
    expect(platform.identity()).toEqual({ start: START, secret: SECRET });
    expect(platform.running()).toBe(true);
    platform.start({ image: "sylo-browser:local", env: {} });
    await platform.destroy();
    await platform.fetch(8790, "/sylo");
    await platform.fetch(8080, "/health");
    await expect(platform.fetch(9222, "/json/version")).rejects.toThrow();
    expect(sent).toEqual(["http://localhost:18790/sylo", "http://127.0.0.1:8780/health"]);
  });
});
