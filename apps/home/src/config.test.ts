// The home's workerd configuration: the edge's compatibility settings in every one of its environments, no binding but the home's own (no key
// of ours, nothing read from the computer's environment), and a command line that listens on the loopback address alone.

import { PRODUCTION_EDGE_HOST, PRODUCTION_EDGE_ORIGIN, STAGING_EDGE_HOST, STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { experimental_readRawConfig } from "wrangler";
import { EDGE_CONFIG, edgeCompatibility, edgeConnectSettings, HOME_WORKER, rootsFor, unlistedBlobsOn } from "./build.ts";
import { connectSettings, EDGE_ORIGINS, edgeOrigin, HOME_BINDINGS, homeArgs, homeConfig, isConnectSetting } from "./config.ts";

const modules = [
  { name: HOME_WORKER, type: "esModule" },
  { name: "0123abcd-sylo_crypto.wasm", type: "wasm" },
] as const;

function built(): string {
  const { date, flags } = edgeCompatibility();
  return homeConfig({
    modules,
    compatibilityDate: date,
    compatibilityFlags: flags,
    environment: "staging",
    edge: STAGING_EDGE_ORIGIN,
    version: "1.2.3",
  });
}

/** The `bindings = [...]` of the home's Worker, one per line as the generator writes them. */
function bindings(config: string): string[] {
  const [, list = ""] = config.match(/\n {2}bindings = \[\n([\s\S]*?)\n {2}\],/) ?? [];
  return list.split("\n").map((line) => line.trim());
}

describe("homeConfig", () => {
  it("runs the edge's Worker with the compatibility settings of every one of its environments", () => {
    const config = built();
    const environments = Object.keys(experimental_readRawConfig({ config: EDGE_CONFIG }).rawConfig.env ?? {});
    expect(environments).toEqual(expect.arrayContaining(["staging", "production"]));
    for (const environment of [undefined, ...environments]) {
      const { date, flags } = edgeCompatibility(environment);
      expect(config, environment).toContain(`compatibilityDate = "${date}",`);
      expect(config, environment).toContain(`compatibilityFlags = [${flags.map((flag) => `"${flag}"`).join(", ")}],`);
    }
    expect(config.match(/compatibilityDate/g)).toHaveLength(1);
  });

  it("binds the home's own nine and nothing else: no key of ours, nothing from the environment, no secret of any kind", () => {
    const config = built();
    expect(bindings(config)).toEqual([
      '(name = "SYLO", durableObjectNamespace = "Sylo"),',
      '(name = "LOADER", workerLoader = ()),',
      '(name = "HOME_BLOBS", service = "blobs"),',
      '(name = "HOME_KEEPER", service = "keeper"),',
      '(name = "HOME_EDGE", service = "edge"),',
      '(name = "SYLO_ENV", text = "home"),',
      '(name = "HOME_ENVIRONMENT", text = "staging"),',
      `(name = "HOME_EDGE_ORIGIN", text = "${STAGING_EDGE_ORIGIN}"),`,
      '(name = "HOME_VERSION", text = "1.2.3"),',
    ]);
    expect(bindings(config).map((line) => line.match(/name = "([A-Z_]+)"/)?.[1])).toEqual([...HOME_BINDINGS]);
    for (const kind of ["fromEnvironment", "wrapped", "json", "cryptoKey", "data =", "kvNamespace", "r2Bucket", "queue", "hyperdrive", "unsafeEval"]) {
      expect(config, kind).not.toContain(kind);
    }
  });

  it("hands over the picture engine's two files by name, the one raw data a home's configuration may hold", () => {
    const base = { modules, compatibilityDate: "2026-08-15", compatibilityFlags: [], environment: "staging", version: "1.2.3" } as const;
    const config = homeConfig({ ...base, imageSandbox: { code: "image-sandbox.js", wasm: "image-sandbox.wasm" } });
    expect(bindings(config).slice(HOME_BINDINGS.length)).toEqual([
      '(name = "HOME_IMAGE_SANDBOX", text = embed "image-sandbox.js"),',
      '(name = "HOME_IMAGE_WASM", data = embed "image-sandbox.wasm"),',
    ]);
    expect(config.match(/data =/g)).toHaveLength(1);
    expect(() => homeConfig({ ...base, imageSandbox: { code: "../image-sandbox.js", wasm: "image-sandbox.wasm" } })).toThrow(/plain file name/);
    expect(() => homeConfig({ ...base, imageSandbox: { code: "image-sandbox.js", wasm: 'a"b.wasm' } })).toThrow(/plain file name/);
  });

  it("carries the environment's plain connect settings after its own, and refuses a secret, a key or a token by name", () => {
    const base = { modules, compatibilityDate: "2026-08-15", compatibilityFlags: [], environment: "staging", version: "1.2.3" } as const;
    const connect = { CONNECT_CALLBACK_URL: "https://edge.example.com/oauth/callback", CONNECTOR_GMAIL: "native", GMAIL_CLIENT_ID: "client.example.com" };
    const lines = bindings(homeConfig({ ...base, connect }));
    expect(lines.slice(0, HOME_BINDINGS.length).map((line) => line.match(/name = "([A-Z_]+)"/)?.[1])).toEqual([...HOME_BINDINGS]);
    expect(lines.slice(HOME_BINDINGS.length)).toEqual([
      '(name = "CONNECT_CALLBACK_URL", text = "https://edge.example.com/oauth/callback"),',
      '(name = "CONNECTOR_GMAIL", text = "native"),',
      '(name = "GMAIL_CLIENT_ID", text = "client.example.com"),',
    ]);
    for (const name of [
      "GMAIL_CLIENT_SECRET",
      "COMPOSIO_API_KEY",
      "OPENROUTER_API_KEY",
      "EDGE_SERVICE_KEY",
      "GLITCHTIP_DSN",
      "X_TOKEN_CLIENT_ID",
      "MODEL_ID",
    ]) {
      expect(isConnectSetting(name), name).toBe(false);
      expect(() => homeConfig({ ...base, connect: { [name]: "value" } }), name).toThrow();
    }
    expect(connectSettings({ GMAIL_CLIENT_ID: "a", GMAIL_CLIENT_SECRET: "b", COMPOSIO_API_KEY: "c", CONNECTOR_GMAIL: "", MODEL_ID: "d" })).toEqual({
      GMAIL_CLIENT_ID: "a",
    });
  });

  it("takes from each of the edge's environments its connect settings alone: no secret, key or token reaches a home's build", () => {
    for (const environment of ["local", "staging", "production"] as const) {
      const settings = edgeConnectSettings(environment);
      for (const name of Object.keys(settings)) {
        expect(name, environment).toMatch(/^(?:CONNECT_|CONNECTOR_|COMPOSIO_AUTH_|COMPOSIO_SCOPES_|[A-Z0-9_]+_CLIENT_ID$)/);
        expect(name, environment).not.toMatch(/SECRET|KEY|TOKEN|PASSWORD|DSN/);
      }
    }
    // Where the edge connects accounts, its home connects them back through the same callback.
    for (const environment of ["local", "staging"] as const) {
      expect(edgeConnectSettings(environment).CONNECT_CALLBACK_URL, environment).toMatch(/\/oauth\/callback$/);
    }
    // Staging's connectors go through Composio, each level on the auth config the edge names, which the home's build carries as they are.
    expect(edgeConnectSettings("staging")).toMatchObject({ CONNECTOR_GMAIL: "composio", CONNECTOR_GOOGLE_CALENDAR: "composio" });
  });

  it("names no path, port or address but the public network's allow list, which the keeper's command line fills in", () => {
    const config = built();
    expect(config).not.toMatch(/\bpath =|address =|\/Users\/|\/home\/|127\.0\.0\.1|localhost/);
    expect(config).toContain('(name = "internet", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true)))');
    // The tunnel's own service reaches public addresses alone too: only a local build's may reach this computer.
    expect(config).toContain('(name = "edge", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true)))');
    expect(config).toContain('globalOutbound = "internet"');
    expect(config).toContain('durableObjectStorage = (localDisk = "do")');
  });

  it("names roots only when given them, on both ways out, each one a PEM certificate and nothing that could end its string", () => {
    const base = { modules, compatibilityDate: "2026-08-15", compatibilityFlags: [], environment: "staging" } as const;
    const plain = homeConfig(base);
    expect(plain).not.toContain("trustedCertificates");
    expect(plain).not.toContain("const roots");

    const root = "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----\n";
    const config = homeConfig({ ...base, roots: [root, root.trimEnd()] });
    const tls = "tlsOptions = (trustBrowserCas = true, trustedCertificates = .roots)";
    expect(config).toContain(`(name = "internet", network = (allow = ["public"], ${tls}))`);
    expect(config).toContain(`(name = "edge", network = (allow = ["public"], ${tls}))`);
    expect(config).toContain('"-----BEGIN CERTIFICATE-----\\nQUJD\\n-----END CERTIFICATE-----\\n",');
    expect(config).toContain('"-----BEGIN CERTIFICATE-----\\nQUJD\\n-----END CERTIFICATE-----",');

    for (const bad of [
      'x"), (name = "EVIL',
      '-----BEGIN CERTIFICATE-----\nQU"JD\n-----END CERTIFICATE-----\n',
      `${root}${root}`,
      "-----BEGIN PRIVATE KEY-----\nQUJD\n-----END PRIVATE KEY-----\n",
    ]) {
      expect(() => homeConfig({ ...base, roots: [bad] }), bad).toThrow(/PEM/);
    }
  });

  it("carries roots on Windows alone, and takes every one this Node has", () => {
    expect([unlistedBlobsOn("win32"), unlistedBlobsOn("darwin"), unlistedBlobsOn("linux")]).toEqual([true, false, false]);
    expect(rootsFor("darwin")).toBeUndefined();
    expect(rootsFor("linux")).toBeUndefined();
    const roots = rootsFor("win32") ?? [];
    expect(roots.length).toBeGreaterThan(100);
    const base = { modules, compatibilityDate: "2026-08-15", compatibilityFlags: [], environment: "staging" } as const;
    expect(homeConfig({ ...base, roots })).toContain("trustedCertificates = .roots");
  });

  it("refuses a module or setting that would write outside its string or its folder", () => {
    const base = { modules, compatibilityDate: "2026-08-15", compatibilityFlags: [], environment: "staging" } as const;
    expect(() => homeConfig({ ...base, modules: [{ name: "../x.js", type: "esModule" }] })).toThrow();
    expect(() => homeConfig({ ...base, modules: [{ name: "a.wasm", type: "wasm" }] })).toThrow(/entry/);
    expect(() => homeConfig({ ...base, compatibilityFlags: ['x"), (name = "EVIL'] })).toThrow();
    expect(() => homeConfig({ ...base, compatibilityDate: "soon" })).toThrow();
    expect(() => homeConfig({ ...base, version: 'x"), (name = "EVIL' })).toThrow();
  });

  it("names each environment's own edge for its home, and none for a local one, which names its own", () => {
    expect(EDGE_ORIGINS).toEqual({ staging: STAGING_EDGE_ORIGIN, production: PRODUCTION_EDGE_ORIGIN });
    expect(PRODUCTION_EDGE_ORIGIN).toBe(`https://${PRODUCTION_EDGE_HOST}`);
    const base = { modules, compatibilityDate: "2026-08-15", compatibilityFlags: [], version: "1.2.3" } as const;
    const production = homeConfig({ ...base, environment: "production", edge: EDGE_ORIGINS.production ?? "" });
    expect(production).toContain('(name = "HOME_ENVIRONMENT", text = "production"),');
    expect(production).toContain(`(name = "HOME_EDGE_ORIGIN", text = "${PRODUCTION_EDGE_ORIGIN}"),`);
    expect(production).not.toContain("staging");
    expect(() => homeConfig({ ...base, environment: "production", edge: STAGING_EDGE_ORIGIN })).toThrow();
  });

  it("takes an edge's origin only as the app's build names one: https with no port, or this computer for a local build", () => {
    expect(edgeOrigin(STAGING_EDGE_ORIGIN, "staging")).toBe(STAGING_EDGE_ORIGIN);
    expect(edgeOrigin(`${STAGING_EDGE_ORIGIN}/`, "staging")).toBe(STAGING_EDGE_ORIGIN);
    expect(edgeOrigin(`${PRODUCTION_EDGE_ORIGIN}/`, "production")).toBe(PRODUCTION_EDGE_ORIGIN);
    expect(edgeOrigin("http://127.0.0.1:8787", "local")).toBe("http://127.0.0.1:8787");
    for (const [origin, environment] of [
      [`http://${STAGING_EDGE_HOST}`, "staging"],
      [`https://${STAGING_EDGE_HOST}:8443`, "staging"],
      [`https://someone@${STAGING_EDGE_HOST}`, "staging"],
      [`${STAGING_EDGE_ORIGIN}/connect`, "staging"],
      [`${STAGING_EDGE_ORIGIN}?x=1`, "staging"],
      ["http://127.0.0.1:8787", "staging"],
      [STAGING_EDGE_ORIGIN, "local"],
      [STAGING_EDGE_ORIGIN, "production"],
      ["https://edge.example.com", "production"],
      [`https://${PRODUCTION_EDGE_HOST}.example.com`, "production"],
      [`https://${PRODUCTION_EDGE_HOST}:8443`, "production"],
      [`http://${PRODUCTION_EDGE_HOST}`, "production"],
      ["http://127.0.0.1:8787", "production"],
      ["http://192.168.0.2:8787", "local"],
    ] as const) {
      expect(edgeOrigin(origin, environment), origin).toBeUndefined();
    }
    const local = homeConfig({ modules, compatibilityDate: "2026-08-15", compatibilityFlags: [], environment: "local", edge: "http://127.0.0.1:8787" });
    expect(local).toContain('(name = "edge", network = (allow = ["public", "local"], tlsOptions = (trustBrowserCas = true)))');
    expect(local).toContain('(name = "internet", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true)))');
  });
});

describe("homeArgs", () => {
  const places = { config: "/a/config.capnp", objects: "/a/do", blobs: "/a/blobs", keeper: "/a/bridge/keeper.sock", port: 0 };

  it("listens on the loopback address alone, with the folders and the keeper's socket named on the command line", () => {
    expect(homeArgs({ ...places, controlFd: 3 })).toEqual([
      "serve",
      "--experimental",
      "--directory-path=do=/a/do",
      "--directory-path=blobs=/a/blobs",
      "--external-addr=keeper=unix:/a/bridge/keeper.sock",
      "--socket-addr=http=127.0.0.1:0",
      "--control-fd=3",
      "/a/config.capnp",
    ]);
  });

  it("takes a keeper on a loopback port and Windows's absolute paths, the rest of the command line as it is", () => {
    const windows = { config: "C:\\a b\\config.capnp", objects: "C:\\a b\\do", blobs: "d:/a/blobs", keeper: { port: 8123 }, port: 0 };
    expect(homeArgs({ ...windows, controlFd: 3 })).toEqual([
      "serve",
      "--experimental",
      "--directory-path=do=C:\\a b\\do",
      "--directory-path=blobs=d:/a/blobs",
      "--external-addr=keeper=127.0.0.1:8123",
      "--socket-addr=http=127.0.0.1:0",
      "--control-fd=3",
      "C:\\a b\\config.capnp",
    ]);
    expect(homeArgs({ ...places, keeper: { port: 65_535 } })).toContain("--external-addr=keeper=127.0.0.1:65535");
  });

  it("refuses a relative path, one with a line break, and a port that isn't one", () => {
    expect(() => homeArgs({ ...places, objects: "do" })).toThrow();
    expect(() => homeArgs({ ...places, keeper: "/a/\nb" })).toThrow();
    expect(() => homeArgs({ ...places, port: 70_000 })).toThrow();
    expect(() => homeArgs({ ...places, port: 1.5 })).toThrow();
  });

  it("refuses a Windows path that hangs on the current folder or drive, that workerd or SQLite can't use, or that has a line break, in every place", () => {
    const relative = ["do", "a\\do", ".\\do", "..\\do", "../do", "C:do", "C:", "\\do", "1:\\do", "CC:\\do", ""];
    for (const path of [...relative, "\\\\?\\C:\\do", "\\\\host\\share\\do", "C:\\a\nb", "C:\\a\rb", "C:/a\0b"]) {
      for (const place of ["config", "objects", "blobs"]) {
        expect(() => homeArgs({ ...places, [place]: path }), `${place} ${path}`).toThrow("absolute");
      }
    }
  });

  it("takes a unix socket by a POSIX path alone: none has a Windows path, or lies beyond a line break", () => {
    for (const keeper of ["k.sock", "C:\\a\\k.sock", "C:/a/k.sock", "\\\\.\\pipe\\keeper", "/a/\rk.sock", "/a/\0k.sock", ""]) {
      expect(() => homeArgs({ ...places, keeper }), keeper).toThrow("absolute");
    }
  });

  it("takes a keeper's port only as one something listens on: never 0, which is for listening, or no port at all", () => {
    for (const port of [0, -1, 1.5, 65_536, 70_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => homeArgs({ ...places, keeper: { port } }), String(port)).toThrow("not a port");
    }
  });
});
