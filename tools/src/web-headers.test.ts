import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PRODUCTION_BACKEND,
  PRODUCTION_EDGE_ORIGIN,
  PRODUCTION_HQ_ORIGIN,
  PRODUCTION_KEY_PAGE,
  STAGING_EDGE_ORIGIN,
  STAGING_KEY_PAGE,
} from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

// The headers the web build is served with (apps/app/public/_headers, applied by the Worker that serves it as static assets). They are the page's
// only defence if a script ever gets into it, so what they promise is held here, and a change that loosens one fails.
const FILE = fileURLToPath(new URL("../../apps/app/public/_headers", import.meta.url));
const text = readFileSync(FILE, "utf8");

/** The Worker's limits on a `_headers` file: 100 rules, and 2000 characters a line. */
const MAX_RULES = 100;
const MAX_LINE = 2000;
const ONE_YEAR = 31_536_000;

function parse(source: string): Map<string, Map<string, string>> {
  const rules = new Map<string, Map<string, string>>();
  let current: Map<string, string> | undefined;
  for (const line of source.split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) {
      continue;
    }
    if (!/^\s/.test(line)) {
      current = new Map();
      rules.set(line.trim(), current);
      continue;
    }
    expect(current, `a header line before any rule: ${line}`).toBeDefined();
    if (line.trim().startsWith("!")) {
      current?.set(`!${line.trim().slice(1).trim().toLowerCase()}`, "");
      continue;
    }
    const colon = line.indexOf(":");
    current?.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return rules;
}

function directives(policy: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name !== undefined && name !== "") {
      found.set(name, sources);
    }
  }
  return found;
}

/** The key page's origins, production's and staging's (apps/keys/src/config.ts `FIXED`; the app's twin is features/web-device/origins.ts). */
const KEY_PAGES = [PRODUCTION_KEY_PAGE, STAGING_KEY_PAGE];

const rules = parse(text);
const all = rules.get("/*");
const header = (name: string): string => all?.get(name) ?? "";

describe("the web build's response headers", () => {
  it("fit the Worker's limits and apply to every path", () => {
    expect(rules.size).toBeLessThanOrEqual(MAX_RULES);
    expect(text.split("\n").filter((line) => line.length > MAX_LINE)).toEqual([]);
    expect([...rules.keys()]).toEqual(["/*", "/_expo/static/*", "/assets/*", "/page-frame", "/app-frame", "/thumb-frame"]);
  });

  it("keep what the build names by its contents for a year, and nothing else (a new deploy is seen at once)", () => {
    // /_expo/static (scripts) and /assets (fonts, pictures) carry the hash of their contents in their names: a changed file is a new address, so a browser may keep the old one for good
    for (const path of ["/_expo/static/*", "/assets/*"]) {
      expect([...(rules.get(path) ?? new Map()).entries()], path).toEqual([["cache-control", `public, max-age=${ONE_YEAR}, immutable`]]);
    }
    // the page and the frames are not named by a hash: they keep the Worker's default, which asks the server each time
    expect(all?.has("cache-control")).toBe(false);
    for (const path of ["/page-frame", "/app-frame", "/thumb-frame"]) {
      expect(rules.get(path)?.has("cache-control"), path).toBe(false);
    }
  });

  it("load pictures from the app itself, data and blob, and the edge's site-icon route alone", () => {
    expect(directives(header("content-security-policy")).get("img-src")).toEqual(["'self'", "data:", "blob:", STAGING_EDGE_ORIGIN]);
  });

  it("send transport, framing, sniffing and referrer protection now", () => {
    const hsts = header("strict-transport-security");
    expect(Number.parseInt(hsts.replace("max-age=", ""), 10)).toBeGreaterThanOrEqual(ONE_YEAR);
    // Subdomains are not all known to be https-only, and preload cannot be taken back.
    expect(hsts).not.toMatch(/includeSubDomains|preload/i);
    expect(header("x-content-type-options")).toBe("nosniff");
    expect(header("x-frame-options")).toBe("DENY");
    expect(header("referrer-policy")).toBe("strict-origin-when-cross-origin");
    // HQ alone may frame the app (it opens the person's Sylo beside it); every other site is refused, and X-Frame-Options refuses all where frame-ancestors isn't read.
    expect(directives(header("content-security-policy")).get("frame-ancestors")).toEqual([PRODUCTION_HQ_ORIGIN]);
  });

  it("keep only the browser features the app uses", () => {
    const features = new Map(
      header("permissions-policy")
        .split(",")
        .map((feature) => feature.trim().split("=") as [string, string]),
    );
    const used = ["microphone", "clipboard-read", "clipboard-write"];
    const unused = ["camera", "geolocation", "payment", "usb"];
    expect(used.map((name) => features.get(name))).toEqual(used.map(() => "(self)"));
    expect(unused.map((name) => features.get(name))).toEqual(unused.map(() => "()"));
  });

  // headers_delegate_passkeys_to_key_page_only: the passkey ceremonies of the key page's frame (features/web-device) are the only ones delegated off this origin
  it("delegate passkeys to the key page's two origins and no other", () => {
    const features = new Map(
      header("permissions-policy")
        .split(",")
        .map((feature) => feature.trim().split("=") as [string, string]),
    );
    for (const name of ["publickey-credentials-create", "publickey-credentials-get"]) {
      expect(features.get(name), name).toBe(`(self ${KEY_PAGES.map((origin) => `"${origin}"`).join(" ")})`);
    }
  });

  // no_other_frame_origin: the key page is the web build's only frame onto another origin
  it("frame no site but the app's own and the key page's two origins", () => {
    const frames = directives(header("content-security-policy")).get("frame-src") ?? [];
    expect(frames).toEqual(["'self'", "blob:", ...KEY_PAGES]);
  });

  it("carry a content policy that allows no inline or evaluated script and no source outside ours", () => {
    const full = directives(header("content-security-policy"));
    expect(full.get("default-src")).toEqual(["'none'"]);
    expect(full.get("script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect([full.get("frame-src"), full.get("object-src")]).toEqual([["'self'", "blob:", ...KEY_PAGES], ["blob:"]]);
    expect(header("content-security-policy-report-only")).toBe("");
    for (const name of ["base-uri", "form-action"]) {
      expect(full.get(name), name).toEqual(["'none'"]);
    }
    expect(full.get("frame-ancestors")).toEqual([PRODUCTION_HQ_ORIGIN]);
    for (const [name, sources] of full) {
      expect(
        sources.filter((source) => source === "*" || source === "https:" || source === "http:" || source === "ws:" || source === "wss:"),
        name,
      ).toEqual([]);
      if (name !== "style-src") {
        expect(sources, name).not.toContain("'unsafe-inline'");
      }
      expect(sources, name).not.toContain("'unsafe-eval'");
    }
  });
});

// A production build's export rewrites the file for production's addresses (apps/app/scripts/web-headers.mjs), loaded at run time as the build runs it.
const { headersFor, productionErrorOrigin } = (await import(new URL("../../apps/app/scripts/web-headers.mjs", import.meta.url).href)) as {
  readonly headersFor: (source: string, environment: string | undefined) => string;
  readonly productionErrorOrigin: () => string;
};

describe("a production web build's response headers", () => {
  const production = parse(headersFor(text, "production"));
  const served = production.get("/*");
  const policy = directives(served?.get("content-security-policy") ?? "");
  const staging = directives(header("content-security-policy"));

  it("serve staging's file as it is to every other build", () => {
    expect(headersFor(text, "staging")).toBe(text);
    expect(headersFor(text, undefined)).toBe(text);
  });

  it("reach production's edge, backend and error tracker, and nothing of staging's or a generated address", () => {
    const edge = PRODUCTION_EDGE_ORIGIN;
    expect(policy.get("connect-src")).toEqual(["'self'", "blob:", productionErrorOrigin(), PRODUCTION_BACKEND, edge, edge.replace("https://", "wss://")]);
    expect(policy.get("img-src")).toEqual(["'self'", "data:", "blob:", edge]);
  });

  it("frame the app's own and production's key page alone, and delegate passkeys to it alone", () => {
    expect(policy.get("frame-src")).toEqual(["'self'", "blob:", PRODUCTION_KEY_PAGE]);
    const features = new Map((served?.get("permissions-policy") ?? "").split(",").map((feature) => feature.trim().split("=") as [string, string]));
    for (const name of ["publickey-credentials-create", "publickey-credentials-get"]) {
      expect(features.get(name), name).toBe(`(self "${PRODUCTION_KEY_PAGE}")`);
    }
  });

  // Never looser than staging's: the same directives, each with no more sources, and every other header and rule byte for byte.
  it("change nothing else, and allow no directive more sources than staging's has", () => {
    expect([...policy.keys()]).toEqual([...staging.keys()]);
    for (const [name, sources] of policy) {
      expect(sources.length, name).toBeLessThanOrEqual(staging.get(name)?.length ?? 0);
      if (!["connect-src", "img-src", "frame-src"].includes(name)) {
        expect(sources, name).toEqual(staging.get(name));
      }
      expect(
        sources.filter((source) => /\*|^https?:$|^wss?:$|^'unsafe-eval'$/.test(source)),
        name,
      ).toEqual([]);
    }
  });

  it("send every other header, and every other path's rule, as staging's", () => {
    const rewritten = (path: string, name: string): boolean => path === "/*" && ["content-security-policy", "permissions-policy"].includes(name);
    const kept = (from: Map<string, Map<string, string>>) =>
      [...from].map(([path, rule]) => [path, [...rule].filter(([name]) => !rewritten(path, name))] as const);
    expect(kept(production)).toEqual(kept(rules));
    expect([...(served?.keys() ?? [])]).toEqual([...(all?.keys() ?? [])]);
  });
});

// The opener policy: a page of another site that opens the app gets a handle that reaches nothing (it can't navigate the app's tab, message it or
// count its frames), while windows the app opens itself (a connector's consent window) keep working. Every build serves it on every path.
describe("the opener policy, in every environment's build", () => {
  const policy = "same-origin-allow-popups";
  // production's build rewrites the file (apps/app/scripts/web-headers.mjs); every other build serves the committed file. Dev's deploy, a staging
  // build, swaps addresses alone, which tools/src/dev-env/config.test.ts holds byte for byte.
  const builds = ["staging", "production", "local", "preview", "unnamed"];
  const served = (build: string) => parse(headersFor(text, build === "unnamed" ? undefined : build));

  it.each(builds)("severs another site's window from the app, and keeps the app's own popups, in the %s build", (build) => {
    // `same-origin-allow-popups`, not `same-origin`, which would cut the app off from the consent window it opens too
    expect(served(build).get("/*")?.get("cross-origin-opener-policy")).toBe(policy);
  });

  it.each(builds)("is dropped or replaced by no path's rule in the %s build, so the frames' hosts take it too", (build) => {
    for (const [path, rule] of served(build)) {
      expect(rule.has("!cross-origin-opener-policy"), path).toBe(false);
      if (path !== "/*") {
        expect(rule.has("cross-origin-opener-policy"), path).toBe(false);
      }
    }
  });
});

// The app's own description of the page host (apps/app/src/ui/pageDocument.ts), loaded at run time: the app's sources are not this package's to compile.
const PAGE_DOCUMENT = fileURLToPath(new URL("../../apps/app/src/ui/pageDocument.ts", import.meta.url));
const { PAGE_HOST, PAGE_HOST_HEADER_POLICY, PAGE_POLICY } = (await import(PAGE_DOCUMENT)) as {
  PAGE_HOST: string;
  PAGE_HOST_HEADER_POLICY: string;
  PAGE_POLICY: string;
};

describe("the host of a web page your Sylo wrote (/page-frame)", () => {
  const frame = rules.get("/page-frame");
  it("drops the app's policy, framing, referrer and features rule, and sends the page's own in their place", () => {
    for (const name of ["content-security-policy", "x-frame-options", "referrer-policy", "permissions-policy"]) {
      expect(frame?.has(`!${name}`), name).toBe(true);
    }
    expect(frame?.get("content-security-policy")).toBe(PAGE_HOST_HEADER_POLICY);
    expect(frame?.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(frame?.get("referrer-policy")).toBe("no-referrer");
    expect(frame?.get("x-dns-prefetch-control")).toBe("off");
    expect(
      (frame?.get("permissions-policy") ?? "")
        .split(",")
        .map((feature) => feature.trim().split("=")[1])
        .filter((allow) => allow !== "()"),
    ).toEqual([]);
  });

  it("is sandboxed, framed only by the app, and lets the page load nothing from the network", () => {
    const policy = directives(PAGE_HOST_HEADER_POLICY);
    expect(policy.get("sandbox")).toEqual(["allow-scripts"]);
    expect(policy.get("frame-ancestors")).toEqual(["'self'"]);
    for (const name of ["default-src", "connect-src", "frame-src", "child-src", "worker-src", "form-action", "base-uri", "object-src"]) {
      expect(policy.get(name), name).toEqual(["'none'"]);
    }
    const allowed = new Set(["'none'", "'unsafe-inline'", "'unsafe-eval'", "data:", "blob:"]);
    for (const [name, sources] of directives(PAGE_POLICY)) {
      expect(
        sources.filter((source) => !allowed.has(source)),
        name,
      ).toEqual([]);
    }
  });

  it("is the page the app's code describes, byte for byte", () => {
    const file = readFileSync(fileURLToPath(new URL("../../apps/app/public/page-frame.html", import.meta.url)), "utf8");
    expect(file).toBe(PAGE_HOST);
  });
});

const APP_DOCUMENT = fileURLToPath(new URL("../../apps/app/src/features/apps-host/document.ts", import.meta.url));
const { APP_HOST, APP_HOST_HEADER_POLICY } = (await import(APP_DOCUMENT)) as { APP_HOST: string; APP_HOST_HEADER_POLICY: string };

describe("the host of an app's screen (/app-frame)", () => {
  const frame = rules.get("/app-frame");
  it("sends the host policy as a header in place of the app's, so the app's inline scripts run", () => {
    for (const name of ["content-security-policy", "x-frame-options", "referrer-policy", "permissions-policy"]) {
      expect(frame?.has(`!${name}`), name).toBe(true);
    }
    expect(frame?.get("content-security-policy")).toBe(APP_HOST_HEADER_POLICY);
    expect(directives(APP_HOST_HEADER_POLICY).get("script-src")).toEqual(["'unsafe-inline'"]);
    expect(frame?.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(frame?.get("referrer-policy")).toBe("no-referrer");
  });

  it("is sandboxed, framed only by the app, and lets the app load nothing from the network", () => {
    const policy = directives(APP_HOST_HEADER_POLICY);
    expect(policy.get("sandbox")).toEqual(["allow-scripts", "allow-forms"]);
    expect(policy.get("frame-ancestors")).toEqual(["'self'"]);
    for (const name of ["default-src", "connect-src", "frame-src", "child-src", "form-action", "base-uri", "object-src"]) {
      expect(policy.get(name), name).toEqual(["'none'"]);
    }
  });

  it("is the page the app's code describes, byte for byte", () => {
    const file = readFileSync(fileURLToPath(new URL("../../apps/app/public/app-frame.html", import.meta.url)), "utf8");
    expect(file).toBe(APP_HOST);
  });
});

// The Library's thumbnailer host (apps/app/src/features/library/thumb/host.ts): a page is only data to it, so it asks for less than the page host does.
const THUMB_HOST_SOURCE = fileURLToPath(new URL("../../apps/app/src/features/library/thumb/host.ts", import.meta.url));
const { THUMB_HOST, THUMB_HEADER_POLICY, THUMB_POLICY } = (await import(THUMB_HOST_SOURCE)) as {
  THUMB_HOST: string;
  THUMB_HEADER_POLICY: string;
  THUMB_POLICY: string;
};

describe("the host of a page's thumbnail (/thumb-frame)", () => {
  const frame = rules.get("/thumb-frame");
  it("drops the app's policy, framing, referrer and features rule, and sends its own in their place", () => {
    for (const name of ["content-security-policy", "x-frame-options", "referrer-policy", "permissions-policy"]) {
      expect(frame?.has(`!${name}`), name).toBe(true);
    }
    expect(frame?.get("content-security-policy")).toBe(THUMB_HEADER_POLICY);
    expect(frame?.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(frame?.get("referrer-policy")).toBe("no-referrer");
    expect(
      (frame?.get("permissions-policy") ?? "")
        .split(",")
        .map((feature) => feature.trim().split("=")[1])
        .filter((allow) => allow !== "()"),
    ).toEqual([]);
  });

  it("is sandboxed, framed only by the app, runs only its own inline script and loads only pictures held in the data it is given", () => {
    const policy = directives(THUMB_HEADER_POLICY);
    expect(policy.get("sandbox")).toEqual(["allow-scripts"]);
    expect(policy.get("frame-ancestors")).toEqual(["'self'"]);
    for (const name of ["default-src", "connect-src", "frame-src", "child-src", "worker-src", "form-action", "base-uri", "object-src"]) {
      expect(policy.get(name), name).toEqual(["'none'"]);
    }
    const own = directives(THUMB_POLICY);
    expect(own.get("script-src")).toEqual(["'unsafe-inline'"]);
    expect(own.get("img-src")).toEqual(["data:"]);
    expect(own.get("style-src")).toEqual(["'unsafe-inline'"]);
    for (const [name, sources] of own) {
      expect(sources, name).not.toContain("'unsafe-eval'");
      expect(sources, name).not.toContain("blob:");
    }
  });

  it("is the page the app's code describes, byte for byte", () => {
    const file = readFileSync(fileURLToPath(new URL("../../apps/app/public/thumb-frame.html", import.meta.url)), "utf8");
    expect(file).toBe(THUMB_HOST);
  });
});
