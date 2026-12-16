import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { PRODUCTION_HUB_ORIGIN, STAGING_HUB_ORIGIN } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { serverLimits } from "./address-limits.ts";
import { servicesFor, sourceLimitsFor } from "./choose.ts";
import { hubSource } from "./hub.ts";
import { KEPT_TOTALS, notHere, onlyTheirChrome, whenOffered } from "./services.ts";

const binding = {} as ImagesBinding;

describe("servicesFor", () => {
  it("gives a Sylo in the cloud the engine its binding makes", () => {
    for (const deployment of ["staging", "production", "local", undefined]) {
      expect(whenOffered(servicesFor({ SYLO_ENV: deployment, IMAGES: binding }).images), deployment).toBeDefined();
    }
  });

  it("says a cloud deployment with no binding isn't configured for it", () => {
    expect(servicesFor({ SYLO_ENV: "staging" }).images).toEqual(notHere("not_configured"));
  });

  it("gives a home its own engine when its configuration carries one, and never Cloudflare's", () => {
    const loader = {} as WorkerLoader;
    const own = { SYLO_ENV: "home", LOADER: loader, HOME_IMAGE_SANDBOX: "code", HOME_IMAGE_WASM: new ArrayBuffer(1) };
    expect(whenOffered(servicesFor(own).images)).toBeDefined();
    expect(servicesFor({ SYLO_ENV: "home" }).images).toEqual(notHere("home"));
    expect(servicesFor({ SYLO_ENV: "home", IMAGES: binding }).images).toEqual(notHere("home"));
    expect(servicesFor({ SYLO_ENV: "home", IMAGES: binding, LOADER: loader, HOME_IMAGE_SANDBOX: "code" }).images).toEqual(notHere("home"));
  });

  it("gives the cloud Cloudflare's engine however its environment is filled", () => {
    const own = { SYLO_ENV: "staging", LOADER: {} as WorkerLoader, HOME_IMAGE_SANDBOX: "code", HOME_IMAGE_WASM: new ArrayBuffer(1) };
    expect(servicesFor(own).images).toEqual(notHere("not_configured"));
  });
});

describe("servicesFor, the model on the person's computer", () => {
  it("gives a home the way its keeper made, the cloud its word that there is no such computer, and a home with no keeper none", () => {
    const port = { call: async () => new Response() };
    expect(servicesFor({ SYLO_ENV: "home", HOME_LOCAL: port }).localModel).toBe(port);
    expect(servicesFor({ SYLO_ENV: "home" }).localModel).toEqual(notHere("not_configured"));
    expect(servicesFor({ SYLO_ENV: "production", HOME_LOCAL: port }).localModel).toEqual(notHere("cloud"));
  });
});

describe("servicesFor, the error tracker through a keeper", () => {
  it("gives a home the route its keeper made, the cloud its word that it reports by its own address, and a home with no keeper none", () => {
    const route = { dsn: "https://home@reports.home.invalid/1", component: "home", send: async () => new Response() };
    expect(servicesFor({ SYLO_ENV: "home", HOME_REPORTS: route }).keeperReports).toBe(route);
    expect(servicesFor({ SYLO_ENV: "home" }).keeperReports).toEqual(notHere("not_configured"));
    for (const deployment of ["staging", "production", "local", undefined]) {
      expect(servicesFor({ SYLO_ENV: deployment, HOME_REPORTS: route }).keeperReports, deployment).toEqual(notHere("cloud"));
    }
  });
});

describe("servicesFor, the totals of what a person keeps", () => {
  it("holds a Sylo in the cloud to the client protocol's totals, and a home to none, its disk being the limit", () => {
    for (const deployment of ["staging", "production", "local", undefined]) {
      expect(servicesFor({ SYLO_ENV: deployment }).keptTotals, deployment).toEqual({
        attachmentBytes: 262_144_000,
        library: { items: 600, bytes: 268_435_456 },
      });
    }
    expect(KEPT_TOTALS).toEqual(servicesFor({ SYLO_ENV: "production" }).keptTotals);
    expect(servicesFor({ SYLO_ENV: "home" }).keptTotals).toEqual(notHere("home"));
  });
});

describe("whenOffered", () => {
  it("hands over a service as it is, and undefined for a place's word that it has none", () => {
    const engine = { info: async () => ({ format: "image/webp", width: 1, height: 1 }) } as unknown as ImageEngine;
    expect(whenOffered<ImageEngine>(engine)).toBe(engine);
    expect(whenOffered<ImageEngine>(notHere("home"))).toBeUndefined();
  });
});

describe("servicesFor, the anonymous counts", () => {
  it("gives the cloud the writer of its own dataset, and a home nothing, whatever it is handed", () => {
    const dataset = { writeDataPoint: () => undefined };
    for (const deployment of ["staging", "production", "local", undefined]) {
      expect(whenOffered(servicesFor({ SYLO_ENV: deployment, COUNTS: dataset }).counts), deployment).toBeDefined();
    }
    expect(servicesFor({ SYLO_ENV: "staging" }).counts).toEqual(notHere("not_configured"));
    expect(servicesFor({ SYLO_ENV: "home", COUNTS: dataset }).counts).toEqual(notHere("home"));
  });
});

describe("servicesFor, places and flight status", () => {
  it("has neither anywhere yet: the cloud is not configured, a home answers that it has none", () => {
    for (const deployment of ["staging", "production", "local", undefined]) {
      const services = servicesFor({ SYLO_ENV: deployment });
      expect(services.places, deployment).toEqual(notHere("not_configured"));
      expect(services.flights, deployment).toEqual(notHere("not_configured"));
    }
    expect(servicesFor({ SYLO_ENV: "home" }).places).toEqual(notHere("home"));
    expect(servicesFor({ SYLO_ENV: "home" }).flights).toEqual(notHere("home"));
  });
});

describe("servicesFor, who says the plan", () => {
  it("leaves the plan to a home's relay, and to the cloud's own lookup everywhere else", () => {
    expect(servicesFor({ SYLO_ENV: "home" }).planSource).toBe("relay");
    for (const deployment of ["staging", "production", "local", undefined]) {
      expect(servicesFor({ SYLO_ENV: deployment }).planSource, deployment).toBe("own");
    }
  });

  it("gives each place the Hub of its own environment, the same way in the cloud and at a home", () => {
    expect(whenOffered(servicesFor({ SYLO_ENV: "staging" }).hub)?.environment).toBe("staging");
    expect(whenOffered(servicesFor({ SYLO_ENV: "local" }).hub)?.environment).toBe("staging");
    expect(whenOffered(servicesFor({ SYLO_ENV: "production" }).hub)?.environment).toBe("production");
    expect(whenOffered(servicesFor({ SYLO_ENV: "home", HOME_ENVIRONMENT: "production" }).hub)?.environment).toBe("production");
    expect(whenOffered(servicesFor({ SYLO_ENV: "home", HOME_ENVIRONMENT: "staging" }).hub)?.environment).toBe("staging");
    expect(servicesFor({ SYLO_ENV: "home" }).hub).toEqual(notHere("not_configured"));
    expect(servicesFor({}).hub).toEqual(notHere("not_configured"));
  });
});

describe("the live Hub's fetch", () => {
  it("is a plain GET of the environment's own host with the two headers of the hub spec's rule 2, and of nothing but its files", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const answer =
      (status: number, body = "x") =>
      async (url: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(url), init: init as RequestInit });
        return new Response(body, { status });
      };
    const hash = "b".repeat(64);
    const staging = hubSource("staging", answer(200) as typeof fetch);
    expect(await staging.get("head", 100)).toEqual(new TextEncoder().encode("x"));
    expect(await staging.get(`blob/${hash}`, 100)).toBeDefined();
    expect(seen.map((each) => each.url)).toEqual([`${STAGING_HUB_ORIGIN}/v1/head`, `${STAGING_HUB_ORIGIN}/v1/blob/${hash}`]);
    expect(seen[0]?.init.headers).toEqual({ accept: "application/octet-stream, application/json", "user-agent": "sylo-hub/1" });
    expect(seen[0]?.init.method).toBe("GET");
    // nothing else is asked for, whatever the caller passes
    expect(await staging.get("blob/../../x" as never, 100)).toBeUndefined();
    expect(await staging.get("index/XYZ" as never, 100)).toBeUndefined();
    expect(seen).toHaveLength(2);
    const production = hubSource("production", answer(200) as typeof fetch);
    await production.get("head", 100);
    expect(seen[2]?.url).toBe(`${PRODUCTION_HUB_ORIGIN}/v1/head`);
  });

  it("answers undefined for a status other than 200, a file past its limit and a failed fetch", async () => {
    expect(await hubSource("staging", (async () => new Response("x", { status: 404 })) as unknown as typeof fetch).get("head", 100)).toBeUndefined();
    expect(await hubSource("staging", (async () => new Response("x".repeat(101))) as unknown as typeof fetch).get("head", 100)).toBeUndefined();
    expect(
      await hubSource("staging", (async () => {
        throw new Error("down");
      }) as unknown as typeof fetch).get("head", 100),
    ).toBeUndefined();
  });
});

describe("servicesFor, songs", () => {
  it("gives a home none, the cloud with no key and no fake none, and the cloud with a key or an allowed fake a factory of makers", () => {
    expect(servicesFor({ SYLO_ENV: "home" }).music).toEqual(notHere("home"));
    expect(servicesFor({ SYLO_ENV: "home", ELEVENLABS_API_KEY: "xi-key" }).music).toEqual(notHere("home"));
    expect(servicesFor({ SYLO_ENV: "staging" }).music).toEqual(notHere("not_configured"));
    expect(servicesFor({ SYLO_ENV: "production", MUSIC_PROVIDER: "fake" }).music).toEqual(notHere("not_configured"));
    for (const env of [{ ELEVENLABS_API_KEY: "xi-key" }, { SYLO_ENV: "local", MUSIC_PROVIDER: "fake" }]) {
      const music = whenOffered(servicesFor({ SYLO_ENV: "staging", ...env }).music);
      expect(music?.maker).toBeTypeOf("function");
      expect(music?.retention).toBe("retained");
    }
  });
});

describe("servicesFor, custom connectors", () => {
  it("runs a remote server in the cloud, never a package, and none at a home, which has no public-only outbound to hold a name to", () => {
    for (const deployment of ["staging", "local", undefined]) {
      expect(servicesFor({ SYLO_ENV: deployment }).customRuns("remote"), deployment).toEqual({ runs: "sylo" });
      expect(servicesFor({ SYLO_ENV: deployment }).customRuns("package"), deployment).toEqual(notHere("not_configured"));
    }
    expect(servicesFor({ SYLO_ENV: "home" }).customRuns("remote")).toEqual(notHere("home"));
    expect(servicesFor({ SYLO_ENV: "home" }).customRuns("package")).toEqual(notHere("home"));
  });
});

describe("servicesFor, Sylo's own browser", () => {
  it("gives the cloud its box and a home none, so their Chrome is the only browser on their computer, whatever the home is handed", () => {
    for (const deployment of ["staging", "production", "local", undefined]) {
      const services = servicesFor({ SYLO_ENV: deployment });
      expect(services.ownBrowser, deployment).toEqual({ runs: "box" });
      expect(onlyTheirChrome(services), deployment).toBe(false);
    }
    expect(servicesFor({ SYLO_ENV: "home" }).ownBrowser).toEqual(notHere("home"));
    expect(onlyTheirChrome(servicesFor({ SYLO_ENV: "home", HOME_ENVIRONMENT: "staging" }))).toBe(true);
  });

  it("reads only the field: any place without the browser has only their Chrome", () => {
    for (const reason of ["home", "cloud", "not_configured"] as const) {
      expect(onlyTheirChrome({ ownBrowser: notHere(reason) }), reason).toBe(true);
    }
    expect(onlyTheirChrome({ ownBrowser: { runs: "box" } })).toBe(false);
  });
});

describe("servicesFor, the count per source on the Worker's open routes", () => {
  it("leaves it to Cloudflare's bindings in the cloud and to nobody at a home, and gives a standalone server the edge process's one count", () => {
    for (const deployment of ["staging", "production", "local", undefined]) {
      expect(servicesFor({ SYLO_ENV: deployment }).sourceLimits, deployment).toEqual(notHere("cloud"));
      expect(sourceLimitsFor({ SYLO_ENV: deployment }), deployment).toEqual(notHere("cloud"));
    }
    expect(servicesFor({ SYLO_ENV: "home" }).sourceLimits).toEqual(notHere("home"));
    expect(sourceLimitsFor({ SYLO_ENV: "home" })).toEqual(notHere("home"));
    expect(servicesFor({ SYLO_ENV: "standalone" }).sourceLimits).toBe(serverLimits());
    expect(sourceLimitsFor({ SYLO_ENV: "standalone" })).toBe(serverLimits());
  });
});
