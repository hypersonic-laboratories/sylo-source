// The services of a standalone server, field by field: its configuration's, never Cloudflare's and never ours, whatever is bound; its backend reached through
// the binding its configuration makes, or the outbound fetch without one; and no key-release key set to check a receipt against.
import { readKeySet } from "@sylo/protocol/keyrelease/key-set";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reachBox } from "../box/reach.ts";
import { HOME_RECEIPTS, receiptKeysFor } from "../keyrelease.ts";
import type { LogEvent, LogFields } from "../log.ts";
import { TEST_SERVER_ORIGIN, testServer } from "../test-server.ts";
import { serverLimits } from "./address-limits.ts";
import { placeWarnings, serverIdentityFor, servicesFor } from "./choose.ts";
import { instanceServer, notHere, OUTBOUND, ServerIdentityMissing, whenOffered } from "./services.ts";
import { standaloneServices } from "./standalone.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Everything the cloud and a home are given, handed to a standalone server: none of it may become one of its services. */
const HANDED = {
  IMAGES: {} as ImagesBinding,
  COUNTS: { writeDataPoint: () => undefined },
  HOME_LOCAL: { call: async () => new Response() },
  HOME_REPORTS: { dsn: "https://home@reports.example.invalid/1", component: "home", send: async () => new Response() },
  ELEVENLABS_API_KEY: "xi-key",
  HOME_ENVIRONMENT: "staging",
} as const;

describe("a standalone server's services", () => {
  it("answer every field, and take none of what the cloud or a home is handed", () => {
    const services = servicesFor({ SYLO_ENV: "standalone", ...HANDED });
    expect(services.images).toEqual(notHere("not_configured"));
    expect(services.localModel).toEqual(notHere("standalone"));
    expect(services.newsPool).toEqual(notHere("standalone"));
    expect(services.keeperReports).toEqual(notHere("standalone"));
    expect(services.counts).toEqual(notHere("standalone"));
    expect(services.places).toEqual(notHere("not_configured"));
    expect(services.flights).toEqual(notHere("not_configured"));
    expect(services.music).toEqual(notHere("standalone"));
    expect(services.uncensored).toEqual(notHere("standalone"));
    expect(services.keptTotals).toEqual(notHere("standalone"));
    expect(services.planSource).toEqual({ day: { usd: 20, calls: 20_000 } });
    expect(services.customRuns("remote")).toEqual(notHere("standalone"));
    expect(services.customRuns("package")).toEqual(notHere("standalone"));
    expect(services.hub).toEqual(notHere("standalone"));
    expect(services.ownBrowser).toEqual(notHere("standalone"));
    expect(services.ownComputer).toEqual(notHere("standalone"));
    expect(services.computers).toEqual({ reaches: "hosts" });
    expect(services.receipts).toEqual(notHere("standalone"));
    expect(services.backendTransport).toBe(OUTBOUND);
    // No identity key was given: no crypto instance is made, rather than one with no server.
    expect(services.serverIdentity).toEqual(notHere("not_configured"));
    // No Cloudflare binding counts the open routes there, so the edge process's own count does.
    expect(services.sourceLimits).toBe(serverLimits());
  });

  it("read no live Hub whatever HUB_LIVE says, nor a news pool, both being ours or the cron's", () => {
    for (const HubLive of ["on", undefined]) {
      expect(servicesFor({ SYLO_ENV: "standalone", HUB_LIVE: HubLive }).hub, HubLive).toEqual(notHere("standalone"));
    }
    const signingAsStaging = { SYLO_ENV: "standalone", STANDALONE_ENVIRONMENT: "staging" };
    expect(servicesFor(signingAsStaging).hub).toEqual(notHere("standalone"));
  });

  it("make pictures with the home's engine where the configuration carries it, and never with Cloudflare's", () => {
    const own = { SYLO_ENV: "standalone", LOADER: {} as WorkerLoader, HOME_IMAGE_SANDBOX: "code", HOME_IMAGE_WASM: new ArrayBuffer(1) };
    expect(whenOffered(servicesFor(own).images)).toBeDefined();
    expect(servicesFor({ ...own, HOME_IMAGE_WASM: undefined, IMAGES: HANDED.IMAGES }).images).toEqual(notHere("not_configured"));
  });

  it("reach no box: a browser or a computer of ours is not configured there", () => {
    const services = servicesFor({ SYLO_ENV: "standalone" });
    expect(reachBox(undefined, { SYLO_ENV: "standalone" }, services.ownBrowser)).toEqual({ unavailable: "not_configured" });
  });
});

describe("a day ceiling a standalone server cannot read", () => {
  it("is said in the Worker's output as a Sylo's services are made, content-free, and an unset or readable one is not", () => {
    const lines: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
    const log = (event: LogEvent, fields: LogFields) => {
      lines.push({ event, fields });
    };
    standaloneServices({ SPEND_DAY_USD: "5" }, log);
    standaloneServices({}, log);
    standaloneServices({ SPEND_DAY_USD: "off" }, log);
    expect(lines).toEqual([]);
    expect(standaloneServices({ SPEND_DAY_USD: "twenty dollars" }, log).planSource).toEqual({ day: { usd: 20, calls: 20_000 } });
    expect(lines).toEqual([{ event: "spend.day_unreadable", fields: {} }]);
  });

  it("is the one warning the health check gives, and only on a standalone server", () => {
    expect(placeWarnings({ SYLO_ENV: "standalone", SPEND_DAY_USD: "twenty" })).toEqual(["spend_day_unreadable"]);
    for (const value of [undefined, "", "off", "5"]) {
      expect(placeWarnings({ SYLO_ENV: "standalone", SPEND_DAY_USD: value }), String(value)).toEqual([]);
    }
    for (const deployment of ["staging", "production", "local", "home", undefined]) {
      expect(placeWarnings({ SYLO_ENV: deployment, SPEND_DAY_USD: "twenty" }), deployment).toEqual([]);
    }
  });
});

describe("the way to a standalone server's backend", () => {
  it("is the backend its configuration binds, which gets the request as it was made", async () => {
    const seen: { readonly url: string; readonly method: string | undefined }[] = [];
    const Backend = {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push({ url: String(input), method: init?.method });
        return new Response("bound");
      },
    };
    const global = vi.spyOn(globalThis, "fetch");
    const transport = whenOffered(servicesFor({ SYLO_ENV: "standalone", BACKEND: Backend }).backendTransport);
    const answer = await transport?.fetch("https://sylo.example.com/v1/devices", { method: "POST" });
    expect(await answer?.text()).toBe("bound");
    expect(seen).toEqual([{ url: "https://sylo.example.com/v1/devices", method: "POST" }]);
    expect(global).not.toHaveBeenCalled();
  });

  it("is the outbound fetch where none is bound, or workerd bound the name with no value", async () => {
    const global = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("outbound"));
    for (const Backend of [undefined, null]) {
      const transport = whenOffered(servicesFor({ SYLO_ENV: "standalone", BACKEND: Backend }).backendTransport);
      expect(transport, String(Backend)).toBe(OUTBOUND);
      expect(await (await transport?.fetch("https://sylo.example.com/v1/devices"))?.text()).toBe("outbound");
    }
    expect(global).toHaveBeenCalledTimes(2);
  });

  it("is the outbound fetch in the cloud whatever is bound, and none at a home, whose routes go through its keeper", () => {
    for (const deployment of ["staging", "production", "local", undefined]) {
      expect(servicesFor({ SYLO_ENV: deployment, BACKEND: { fetch: async () => new Response() } }).backendTransport, deployment).toBe(OUTBOUND);
    }
    expect(servicesFor({ SYLO_ENV: "home" }).backendTransport).toEqual(notHere("home"));
  });
});

describe("what a release's receipt is checked against", () => {
  it("is nothing on a standalone server, never production's key-release keys, and the build's set is not even read", () => {
    const logged: LogEvent[] = [];
    const log = (event: LogEvent) => {
      logged.push(event);
    };
    const receipts = servicesFor({ SYLO_ENV: "standalone" }).receipts;
    expect(receiptKeysFor({}, "standalone", receipts, log)).toBeUndefined();
    expect(logged).toEqual([]);
  });

  it("is the build's key set in the cloud, the home device's key at a home, and nothing for an unknown deployment", () => {
    const production = readKeySet("production");
    expect(production.ok && production.set !== undefined).toBe(true);
    expect(receiptKeysFor({}, "production", servicesFor({ SYLO_ENV: "production" }).receipts)).toEqual(production.ok ? production.set : undefined);
    expect(servicesFor({ SYLO_ENV: "production" }).receipts).toEqual({ against: "key_set" });
    expect(receiptKeysFor({}, "home", servicesFor({ SYLO_ENV: "home" }).receipts)).toBe(HOME_RECEIPTS);
    expect(receiptKeysFor({}, undefined, servicesFor({}).receipts)).toBeUndefined();
  });
});

describe("a standalone server's identity", () => {
  it("is its key's id and the core's proofs with its key, given the key, its id, its origin, its release and how its codes arrive", () => {
    const server = testServer();
    const identity = whenOffered(servicesFor({ SYLO_ENV: "standalone", ...server.variables }).serverIdentity);
    expect(identity?.server).toEqual(server.id);
    expect(instanceServer({ serverIdentity: identity ?? notHere("not_configured") })).toEqual({ server: server.id });
  });

  it("is not configured, and makes no crypto instance, with any part of it missing or out of form, or an environment it can't sign under", () => {
    const { variables } = testServer();
    const unfit: Record<string, unknown>[] = [
      { SERVER_KEY: undefined },
      { SERVER_KEY: null },
      { SERVER_KEY: `${variables.SERVER_KEY}A` },
      { SERVER_KEY_ID: undefined },
      { SERVER_KEY_ID: variables.SERVER_KEY_ID.slice(1) },
      { SERVER_ORIGIN: undefined },
      { SERVER_ORIGIN: "http://server.example.com" },
      { SIGN_IN_CODE: undefined },
      { SIGN_IN_CODE: "Email" },
      { SYLO_RELEASE: undefined },
      { SYLO_RELEASE: "" },
      { STANDALONE_ENVIRONMENT: "local" },
    ];
    for (const change of unfit) {
      const services = servicesFor({ SYLO_ENV: "standalone", ...variables, ...change });
      expect(services.serverIdentity, JSON.stringify(change)).toEqual(notHere("not_configured"));
      expect(() => instanceServer(services), JSON.stringify(change)).toThrow(ServerIdentityMissing);
    }
  });

  it("is none, by design, in the cloud and at a home, whatever is set, so their instances are made with no server", () => {
    const { variables } = testServer();
    for (const deployment of ["local", "staging", "production", undefined]) {
      const services = servicesFor({ SYLO_ENV: deployment, ...variables });
      expect(services.serverIdentity, deployment).toEqual(notHere("cloud"));
      expect(instanceServer(services), deployment).toEqual({});
    }
    expect(servicesFor({ SYLO_ENV: "home", ...variables }).serverIdentity).toEqual(notHere("home"));
    expect(instanceServer(servicesFor({ SYLO_ENV: "home", ...variables }))).toEqual({});
  });

  it("is picked for the Worker's own routes exactly as each place's services say it", () => {
    const { variables, id } = testServer();
    for (const deployment of ["local", "staging", "production", "home", "standalone", "unknown", undefined]) {
      for (const handed of [{}, variables, { ...variables, SERVER_ORIGIN: TEST_SERVER_ORIGIN.replace("https", "http") }]) {
        const picked = serverIdentityFor({ SYLO_ENV: deployment, ...handed });
        const placed = servicesFor({ SYLO_ENV: deployment, ...handed }).serverIdentity;
        const kind = (identity: typeof picked) => ("notHere" in identity ? identity : { server: identity.server });
        expect(kind(picked), `${deployment} ${Object.keys(handed).length}`).toEqual(kind(placed));
      }
    }
    expect(whenOffered(serverIdentityFor({ SYLO_ENV: "standalone", ...variables }))?.server).toEqual(id);
  });
});
