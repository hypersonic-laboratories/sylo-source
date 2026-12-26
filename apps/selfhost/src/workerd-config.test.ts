import { describe, expect, it } from "vitest";
import { type BundleDescription, edgeArgs, edgeConfig, SYLO_CLASS } from "./workerd-config.ts";

const BUNDLE: BundleDescription = {
  modules: [
    { name: "edge-worker.js", type: "esModule" },
    { name: "abc-sylo_crypto.wasm", type: "wasm" },
  ],
  compatibilityDate: "2026-08-15",
  compatibilityFlags: ["nodejs_compat"],
  settings: { MODEL_ID: "provider/model-1", CORE_MEMORY: "1" },
  imageSandbox: { code: "image-sandbox.js", wasm: "image-sandbox.wasm" },
  release: "2026.12.1",
};

describe("the edge's workerd configuration", () => {
  const config = edgeConfig({ bundle: BUNDLE, environment: ["SYLO_ENV", "OPENROUTER_API_KEY"], backendBinding: "BACKEND", outbound: ["public"] });

  it("serves the Sylo class alone, with its storage on the disk service and SQLite on", () => {
    expect(config).toContain(`(className = "Sylo", uniqueKey = "${SYLO_CLASS.key}", enableSql = true)`);
    expect(config).toContain('(name = "SYLO", durableObjectNamespace = "Sylo")');
    expect(config).toContain('durableObjectStorage = (localDisk = "objects")');
    expect(config).not.toMatch(/NewsPool|PhoneCall|"Chat"|NEWS_POOL|PHONE_CALL|"CHAT"|KEYRELEASE|COUNTS|IMAGES"|BOX_BACKUPS/);
  });

  it("binds the image's release as the edge's SYLO_RELEASE, which its proofs name, and refuses one a proof's release couldn't hold", () => {
    expect(config).toContain('(name = "SYLO_RELEASE", text = "2026.12.1")');
    for (const release of ["", "with space", "x".repeat(65), '1"2', "-leading"]) {
      expect(() => edgeConfig({ bundle: { ...BUNDLE, release }, environment: [], backendBinding: "BACKEND", outbound: ["public"] }), release).toThrow();
    }
    expect(() => edgeConfig({ bundle: BUNDLE, environment: ["SYLO_RELEASE"], backendBinding: "BACKEND", outbound: ["public"] })).toThrow(/twice/);
  });

  it("embeds each module and keeps the edge's compatibility settings", () => {
    expect(config).toContain('(name = "edge-worker.js", esModule = embed "edge-worker.js")');
    expect(config).toContain('(name = "abc-sylo_crypto.wasm", wasm = embed "abc-sylo_crypto.wasm")');
    expect(config).toContain('compatibilityDate = "2026-08-15"');
    expect(config).toContain('compatibilityFlags = ["nodejs_compat"]');
  });

  it("binds production's settings as text and only the variables the start sets from the environment, as an unset one would read as null", () => {
    expect(config).toContain('(name = "MODEL_ID", text = "provider/model-1")');
    expect(config).toContain('(name = "OPENROUTER_API_KEY", fromEnvironment = "OPENROUTER_API_KEY")');
    expect(config.match(/fromEnvironment/g)).toHaveLength(2);
    expect(config).not.toContain("DEV_TOKENS");
  });

  it("binds a model the person named from the environment in place of the one carried, and keeps the carried one otherwise", () => {
    const named = edgeConfig({ bundle: BUNDLE, environment: ["SYLO_ENV", "MODEL_ID"], backendBinding: "BACKEND", outbound: ["public"] });
    expect(named).toContain('(name = "MODEL_ID", fromEnvironment = "MODEL_ID")');
    expect(named).not.toContain('(name = "MODEL_ID", text =');
    expect(named).toContain('(name = "CORE_MEMORY", text = "1")');
    expect(config).toContain('(name = "MODEL_ID", text = "provider/model-1")');
    expect(config).not.toContain('fromEnvironment = "MODEL_ID"');
  });

  it("supplies what raw workerd lacks: a cache that misses, the Worker loader, the system's roots", () => {
    expect(config).toContain('cacheApiOutbound = "cache"');
    expect(config).toContain('(name = "LOADER", workerLoader = ())');
    expect(config).toContain("tlsOptions = (trustBrowserCas = true)");
  });

  it("binds the backend as a service of its own, so the edge's outbound network is the deployment's alone: public addresses, for the image", () => {
    expect(config).toContain('allow = ["public"]');
    expect(config).not.toContain("127.0.0.1");
    expect(config).toContain('(name = "backend", external = (http = ()))');
    expect(config).toContain('(name = "BACKEND", service = "backend")');
    const trial = edgeConfig({ bundle: BUNDLE, environment: [], backendBinding: "BACKEND", outbound: ["public", "127.0.0.1/32"] });
    expect(trial).toContain('allow = ["public", "127.0.0.1/32"]');
    expect(() => edgeConfig({ bundle: BUNDLE, environment: [], backendBinding: "BACKEND", outbound: ['public"]'] })).toThrow(/outbound/);
  });

  it("carries the home's picture engine beside the Worker loader", () => {
    expect(config).toContain('(name = "HOME_IMAGE_SANDBOX", text = embed "image-sandbox.js")');
    expect(config).toContain('(name = "HOME_IMAGE_WASM", data = embed "image-sandbox.wasm")');
    expect(() =>
      edgeConfig({
        bundle: { ...BUNDLE, imageSandbox: { code: "../x.js", wasm: "y.wasm" } },
        environment: [],
        backendBinding: "BACKEND",
        outbound: ["public"],
      }),
    ).toThrow();
  });

  it("refuses what could end a string or bind a variable twice", () => {
    expect(() =>
      edgeConfig({ bundle: { ...BUNDLE, settings: { MODEL_ID: 'a"b' } }, environment: [], backendBinding: "BACKEND", outbound: ["public"] }),
    ).toThrow();
    expect(() => edgeConfig({ bundle: BUNDLE, environment: ["SYLO_ENV", "SYLO_ENV"], backendBinding: "BACKEND", outbound: ["public"] })).toThrow(/twice/);
    expect(() => edgeConfig({ bundle: BUNDLE, environment: ["lower"], backendBinding: "BACKEND", outbound: ["public"] })).toThrow();
    const sneaky = {
      ...BUNDLE,
      modules: [
        { name: "edge-worker.js", type: "esModule" as const },
        { name: "../x.wasm", type: "wasm" as const },
      ],
    };
    expect(() => edgeConfig({ bundle: sneaky, environment: [], backendBinding: "BACKEND", outbound: ["public"] })).toThrow(/plain file name/);
    expect(() =>
      edgeConfig({ bundle: { ...BUNDLE, modules: BUNDLE.modules.slice(1) }, environment: [], backendBinding: "BACKEND", outbound: ["public"] }),
    ).toThrow(/entry/);
  });

  it("is run with the objects' folder, a loopback socket and the backend's loopback address on the command line", () => {
    expect(edgeArgs({ config: "/run/sylo/edge/config.capnp", objects: "/data/objects", listen: "127.0.0.1:8787", backend: "127.0.0.1:8080" })).toEqual([
      "serve",
      "--experimental",
      "--directory-path=objects=/data/objects",
      "--socket-addr=http=127.0.0.1:8787",
      "--external-addr=backend=127.0.0.1:8080",
      "/run/sylo/edge/config.capnp",
    ]);
  });
});
