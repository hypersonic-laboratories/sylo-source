import { PRODUCTION_HQ_ORIGIN, STAGING_APP_ORIGIN, STAGING_EDGE_HOST, STAGING_EDGE_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { type Assets, FIXED, type KeysEnv, readDeployment, readOrigins } from "./config.ts";
import { answer } from "./main.ts";

// biome-ignore lint/security/noSecrets: a test's page, whose hash is a placeholder.
const PAGE = '<!doctype html><script src="/page.0123456789abcdef.js" integrity="sha384-x" defer></script>';
const SCRIPT = "void 0";
const CORE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);

/** The build's files as the assets binding serves them, and the paths it was asked for. */
function assets(
  files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>> = {
    "/index.html": PAGE,
    "/page.0123456789abcdef.js": SCRIPT,
    "/core.fedcba9876543210.wasm": CORE,
  },
) {
  const asked: string[] = [];
  const binding: Assets = {
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      asked.push(`${request.method} ${path}`);
      const body = files[path];
      return body === undefined ? new Response("Not found", { status: 404 }) : new Response(body, { status: 200 });
    },
  };
  return { binding, asked };
}

function env(environment: string, files?: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>): KeysEnv & { asked: string[] } {
  const { binding, asked } = assets(files);
  return { ENVIRONMENT: environment, API_ORIGIN: "https://api.staging.example", ASSETS: binding, asked };
}

const STAGING = env("staging");

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name = "", ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }),
  );
}

describe("the key page's Worker", () => {
  it("serves the page with a policy that runs only its own script, framed by the app alone or by the app inside HQ", async () => {
    const { response, route } = await answer(new Request(`${STAGING_KEY_PAGE}/`), STAGING);
    expect([response.status, route]).toEqual([200, "page"]);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const policy = directives(response.headers.get("content-security-policy") ?? "");
    expect(policy.get("default-src")).toEqual(["'none'"]);
    expect(policy.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(policy.get("frame-ancestors")).toEqual([STAGING_APP_ORIGIN, PRODUCTION_HQ_ORIGIN]);
    expect(policy.get("connect-src")).toEqual(["'self'", "https://api.staging.example", STAGING_EDGE_ORIGIN, `wss://${STAGING_EDGE_HOST}`]);
    expect(policy.get("require-trusted-types-for")).toEqual(["'script'"]);
    expect(policy.get("trusted-types")).toEqual(["keys-sw"]);
    for (const name of ["base-uri", "form-action", "object-src"]) {
      expect(policy.get(name), name).toEqual(["'none'"]);
    }
    for (const sources of policy.values()) {
      expect(sources.filter((source) => ["*", "https:", "http:", "'unsafe-inline'", "'unsafe-eval'", "data:", "blob:"].includes(source))).toEqual([]);
    }
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-site");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const features = response.headers.get("permissions-policy") ?? "";
    expect(features).toContain("publickey-credentials-get=(self)");
    expect(features).toContain("publickey-credentials-create=(self)");
    expect(features.split(",").filter((feature) => feature.trim().endsWith("(self)"))).toHaveLength(2);
    // The page is the build's own, read from the assets binding.
    expect(await response.text()).toBe(PAGE);
    expect(STAGING.asked).toEqual(["GET /index.html"]);
  });

  it("serves the build's script and module by their hashed names, with their types, kept for a year, and with the headers", async () => {
    const production = env("production");
    const script = (await answer(new Request("https://keys.sylo.im/page.0123456789abcdef.js"), production)).response;
    expect([script.status, script.headers.get("content-type"), await script.text()]).toEqual([200, "text/javascript; charset=utf-8", SCRIPT]);
    expect(script.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    const { response: core, route } = await answer(new Request("https://keys.sylo.im/core.fedcba9876543210.wasm"), production);
    expect([core.status, route, core.headers.get("content-type")]).toEqual([200, "core", "application/wasm"]);
    expect(new Uint8Array(await core.arrayBuffer())).toEqual(CORE);
    expect(core.headers.get("content-security-policy")).toContain("frame-ancestors https://app.sylo.im https://admin.sylo.im;");
  });

  it("serves the service worker and the signed manifest, never kept, and 404 where the build has none", async () => {
    const production = env("production", { "/sw.js": "void 1", "/manifest.json": "{}", "/manifest.sig": "{}" });
    const sw = await answer(new Request("https://keys.sylo.im/sw.js"), production);
    expect([sw.response.status, sw.route, sw.response.headers.get("content-type"), sw.response.headers.get("cache-control")]).toEqual([
      200,
      "sw",
      "text/javascript; charset=utf-8",
      "no-store",
    ]);
    for (const path of ["/manifest.json", "/manifest.sig"]) {
      const { response, route } = await answer(new Request(`https://keys.sylo.im${path}`), production);
      expect([response.status, route, response.headers.get("content-type"), response.headers.get("cache-control")], path).toEqual([
        200,
        "manifest",
        "application/json",
        "no-store",
      ]);
    }
    expect((await answer(new Request("https://keys.sylo.im/sw.js"), env("production", {}))).response.status).toBe(404);
  });

  it("serves nothing else the binding holds, nor a hashed name the build didn't make", async () => {
    const production = env("production", { "/index.html": PAGE, "/release.json": "{}", "/page.0123456789abcdef.js": SCRIPT });
    for (const path of [
      "/index.html",
      "/release.json",
      "/page.js",
      "/page.0123456789ABCDEF.js",
      "/core.0123456789abcdef.wasm.map",
      "/x/page.0123456789abcdef.js",
    ]) {
      const { response, route } = await answer(new Request(`https://keys.sylo.im${path}`), production);
      expect([response.status, route], path).toEqual([404, "other"]);
    }
    expect(production.asked).toEqual([]);
    const missing = await answer(new Request("https://keys.sylo.im/page.ffffffffffffffff.js"), production);
    expect([missing.response.status, missing.route]).toEqual([404, "other"]);
    const unbuilt = await answer(new Request("https://keys.sylo.im/"), env("production", {}));
    expect([unbuilt.response.status, unbuilt.route]).toEqual([503, "unbuilt"]);
  });

  it("answers HEAD with no body, other methods 405 and other paths 404, all with the headers", async () => {
    const head = (await answer(new Request("https://keys.sylo.im/", { method: "HEAD" }), env("production"))).response;
    expect([head.status, await head.text()]).toEqual([200, ""]);
    expect(head.headers.get("content-security-policy")).toContain("frame-ancestors https://app.sylo.im https://admin.sylo.im;");
    const post = (await answer(new Request("https://keys.sylo.im/", { method: "POST" }), env("production"))).response;
    expect([post.status, post.headers.get("allow")]).toEqual([405, "GET, HEAD"]);
    const other = (await answer(new Request("https://keys.sylo.im/app.js"), env("production"))).response;
    expect(other.status).toBe(404);
    expect(other.headers.get("content-security-policy")).not.toBeNull();
  });

  // The release tool signs for a deployment's key page and app alone: it holds neither the backend's address nor the edge's, so staging's and a
  // preview's sites must be readable without them.
  it("names a deployment's key page and app without its backend or edge", () => {
    expect(readDeployment({ ENVIRONMENT: "staging" })).toEqual({ keyPage: FIXED.staging.keyPage, rpId: FIXED.staging.rpId, app: FIXED.staging.app });
    expect(readDeployment({ ENVIRONMENT: "production", APP_ORIGIN: "https://evil.example" })?.app).toBe("https://app.sylo.im");
    expect(readDeployment({ ENVIRONMENT: "preview", KEY_PAGE_ORIGIN: "https://keys.preview.example", APP_ORIGIN: "https://app.preview.example" })?.rpId).toBe(
      "keys.preview.example",
    );
    expect(
      readDeployment({ ENVIRONMENT: "preview", KEY_PAGE_ORIGIN: "https://keys.preview.example", APP_ORIGIN: "https://keys.preview.example" }),
    ).toBeUndefined();
    expect(readDeployment({ ENVIRONMENT: "nonsense" })).toBeUndefined();
    expect(readDeployment({})).toBeUndefined();
  });

  it("takes production's origins from the spec, staging's with its backend, and a preview's or local's only when they are origins", async () => {
    const Api = "https://api.example";
    const Edge = "https://edge.example";
    expect(readOrigins({ ENVIRONMENT: "production", APP_ORIGIN: "https://evil.example", API_ORIGIN: "https://evil.example" })).toEqual(FIXED.production);
    expect(readOrigins({})).toBeUndefined();
    expect(readOrigins({ ENVIRONMENT: "nonsense" })).toBeUndefined();
    expect(readOrigins({ ENVIRONMENT: "staging" })).toBeUndefined();
    expect(readOrigins({ ENVIRONMENT: "staging", API_ORIGIN: Api, EDGE_ORIGIN: "https://evil.example" })).toEqual({ ...FIXED.staging, api: Api });
    expect(readOrigins({ ENVIRONMENT: "staging", API_ORIGIN: "*" })).toBeUndefined();
    expect(
      readOrigins({
        ENVIRONMENT: "preview",
        KEY_PAGE_ORIGIN: "https://keys.preview.example",
        APP_ORIGIN: "https://app.preview.example",
        API_ORIGIN: Api,
        EDGE_ORIGIN: Edge,
      }),
    ).toEqual({ keyPage: "https://keys.preview.example", rpId: "keys.preview.example", app: "https://app.preview.example", api: Api, edge: Edge });
    expect(
      readOrigins({
        ENVIRONMENT: "local",
        KEY_PAGE_ORIGIN: "http://localhost:8790",
        APP_ORIGIN: "http://localhost:8091",
        API_ORIGIN: "http://localhost:8787",
        EDGE_ORIGIN: "http://localhost:8788",
      })?.rpId,
    ).toBe("localhost");
    expect(
      readOrigins({ ENVIRONMENT: "preview", KEY_PAGE_ORIGIN: "https://keys.preview.example", APP_ORIGIN: "https://app.preview.example", EDGE_ORIGIN: Edge }),
    ).toBeUndefined();
    for (const [key, app] of [
      ["http://keys.preview.example", "https://app.preview.example"],
      ["https://keys.preview.example/", "https://app.preview.example"],
      ["https://keys.preview.example", "https://keys.preview.example"],
      ["https://keys.preview.example", "*"],
    ]) {
      expect(
        readOrigins({ ENVIRONMENT: "preview", KEY_PAGE_ORIGIN: key, APP_ORIGIN: app, API_ORIGIN: Api, EDGE_ORIGIN: Edge }),
        `${key} ${app}`,
      ).toBeUndefined();
    }
    // HQ frames production's and staging's apps alone: a preview or local page keeps its app as its one ancestor, and no var adds another.
    const preview = env("preview");
    const previewEnv = {
      ...preview,
      KEY_PAGE_ORIGIN: "https://keys.preview.example",
      APP_ORIGIN: "https://app.preview.example",
      API_ORIGIN: Api,
      EDGE_ORIGIN: Edge,
    };
    const framed = (await answer(new Request("https://keys.preview.example/"), { ...previewEnv, HQ_ORIGIN: "https://evil.example" } as KeysEnv)).response;
    expect(directives(framed.headers.get("content-security-policy") ?? "").get("frame-ancestors")).toEqual(["https://app.preview.example"]);
    expect([FIXED.production.hq, FIXED.staging.hq]).toEqual([PRODUCTION_HQ_ORIGIN, PRODUCTION_HQ_ORIGIN]);
    expect((await answer(new Request("https://keys.example/"), {})).response.status).toBe(503);
    expect((await answer(new Request("https://keys.sylo.im/"), { ENVIRONMENT: "production" })).response.status).toBe(503);
  });
});
