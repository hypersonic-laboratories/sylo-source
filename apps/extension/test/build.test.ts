// The build script says whose backend an extension pairs with, and refuses to build when it isn't said; its manifest lets the worker reach them.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PRODUCTION_APP_ORIGIN,
  PRODUCTION_BACKEND,
  PRODUCTION_EDGE_ORIGIN,
  PRODUCTION_LINK_HOST,
  STAGING_APP_ORIGIN,
  STAGING_EDGE_ORIGIN,
} from "@sylo/protocol/deployments";
import { afterAll, describe, expect, it } from "vitest";
import { endpointsFor } from "../../app/src/core/config/endpoints.ts";
import { refusedOrigins } from "../src/app-origins.ts";
import { buildHosts } from "../src/build-hosts.ts";

const script = fileURLToPath(new URL("../build.mjs", import.meta.url));

function refusal(args: readonly string[]): { readonly status: number | null; readonly stderr: string } {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

describe("the build script", () => {
  it("refuses to build without an explicit environment, and with one it doesn't know, rather than build for this machine", () => {
    for (const args of [[], ["--out", "/nonexistent-out"], ["--env", "preview"], ["--env", "Production"], ["--env", ""]]) {
      const run = refusal(args);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain("--env local|staging|production");
    }
  });

  it("refuses a production build any address but production's own, and every development option", () => {
    for (const args of [
      ["--api", "https://backend.example"],
      ["--edge", "wss://edge.example/connect"],
      ["--api", "http://localhost:8787"],
      ["--edge", "ws://127.0.0.1:8788/connect"],
    ]) {
      const run = refusal(["--env", "production", ...args, "--out", "/nonexistent-out"]);
      expect(run.status, args.join(" ")).toBe(2);
      expect(run.stderr).toContain("production's own backend and edge");
    }
    for (const args of [["--link-host", "link.example.test"], ["--dev-link", "dev-link.json"], ["--details"], ["--name", "Sylo Dev"]]) {
      const run = refusal(["--env", "production", ...args, "--out", "/nonexistent-out"]);
      expect(run.status, args.join(" ")).toBe(2);
      expect(run.stderr).toContain(`A production build takes no ${args[0]}`);
    }
  });

  it("refuses a link file in a store build: it would give a kept link a second edge and backend beside the build's own", () => {
    const run = refusal(["--env", "staging", "--api", "https://backend.example", "--store", "--dev-link", "dev-link.json", "--out", "/nonexistent-out"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("A store build takes no --dev-link");
  });

  it("refuses a staging build without its backend's address, which no default names: that build could never pair", () => {
    const run = refusal(["--env", "staging", "--out", "/nonexistent-out"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("--api <https origin>");
  });

  it("refuses a backend address a sign-in can't cross safely", () => {
    const run = refusal(["--env", "staging", "--api", "http://backend.example", "--out", "/nonexistent-out"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("--api takes an https://");
  });

  it("refuses an edge reached over plain ws away from this machine", () => {
    const run = refusal(["--env", "staging", "--api", "https://backend.example", "--edge", "ws://evil.example", "--out", "/nonexistent-out"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("--edge takes a wss://");
  });

  it("refuses a pattern for a host, which would ask for every site", () => {
    for (const args of [
      ["--api", "https://*"],
      ["--api", "https://*.x"],
      ["--api", "https://backend.example", "--edge", "wss://*/connect"],
      ["--api", "https://backend.example", "--edge", "wss://*.x/connect"],
    ]) {
      const run = refusal(["--env", "staging", ...args, "--out", "/nonexistent-out"]);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain("plain host name");
    }
  });
});

describe("the hosts a build lets the worker reach", () => {
  it("are a staging build's backend and edge, which list no extension for CORS", () => {
    expect(buildHosts({ env: "staging", apiUrl: "https://backend.example" })).toEqual(["https://backend.example/*", `${STAGING_EDGE_ORIGIN}/*`]);
  });

  it("follow the edge a staging build is given", () => {
    expect(buildHosts({ env: "staging", apiUrl: "https://backend.example/", edgeUrl: "wss://edge.example/connect" })).toEqual([
      "https://backend.example/*",
      "https://edge.example/*",
    ]);
  });

  it("are the origins the extension itself will call", () => {
    for (const choice of [
      { env: "staging", apiUrl: "https://backend.example" },
      { env: "staging", apiUrl: "https://backend.example:8443/x", edgeUrl: "wss://edge.example:444/connect" },
      { env: "staging", apiUrl: "https://[2001:db8::1]", edgeUrl: "wss://192.0.2.1" },
    ]) {
      const endpoints = endpointsFor(choice, "web");
      expect(buildHosts(choice)).toEqual([`${endpoints.apiOrigin}/*`, `${endpoints.edgeOrigin}/*`]);
    }
  });

  it("are none for a store build, which only an https staging build can be: its fetches are answered with CORS for the store item's origin", () => {
    expect(buildHosts({ env: "staging", apiUrl: "https://backend.example" }, true)).toEqual([]);
    expect(buildHosts({ env: "staging", apiUrl: "https://backend.example", edgeUrl: "wss://edge.example/connect" }, true)).toEqual([]);
    expect(() => buildHosts({ env: "local" }, true)).toThrow("--store");
    expect(() => buildHosts({ env: "staging", apiUrl: "http://localhost:8787" }, true)).toThrow("--store");
    expect(() => buildHosts({ env: "staging", apiUrl: "https://backend.example", edgeUrl: "ws://127.0.0.1:8788/connect" }, true)).toThrow("--store");
  });

  it("keep a staging build's loopback backend, so a lab build given one still reaches it", () => {
    expect(buildHosts({ env: "staging", apiUrl: "http://localhost:8787" })).toEqual(["http://localhost:8787/*", `${STAGING_EDGE_ORIGIN}/*`]);
  });

  it("are production's own backend and edge for a production build, which needs no address and takes no other", () => {
    const own = [`${PRODUCTION_BACKEND}/*`, `${PRODUCTION_EDGE_ORIGIN}/*`];
    expect(buildHosts({ env: "production" })).toEqual(own);
    expect(buildHosts({ env: "production", apiUrl: `${PRODUCTION_BACKEND}/`, edgeUrl: "wss://edge.sylo.im/connect" })).toEqual(own);
    expect(buildHosts({ env: "production" }, true)).toEqual([]);
    const endpoints = endpointsFor({ env: "production" }, "web");
    expect(own).toEqual([`${endpoints.apiOrigin}/*`, `${endpoints.edgeOrigin}/*`]);
    for (const choice of [
      { env: "production", apiUrl: "https://backend.example" },
      { env: "production", edgeUrl: "wss://edge.example/connect" },
      { env: "production", edgeUrl: `wss://${STAGING_EDGE_ORIGIN.replace("https://", "")}/connect` },
      { env: "production", apiUrl: "http://localhost:8787" },
    ]) {
      expect(() => buildHosts(choice), JSON.stringify(choice)).toThrow("production's own backend and edge");
      expect(() => buildHosts(choice, true), JSON.stringify(choice)).toThrow("production's own backend and edge");
      expect(() => endpointsFor(choice, "web"), JSON.stringify(choice)).toThrow(/EXPO_PUBLIC_(EDGE|API)_URL/);
    }
  });

  it("stay on this machine for a local build", () => {
    expect(buildHosts({ env: "local" })).toEqual(["http://127.0.0.1/*", "http://localhost/*"]);
  });

  it("are refused for a staging build that wasn't told its backend, or was told a pattern or a plain ws edge", () => {
    expect(() => buildHosts({ env: "staging" })).toThrow("--api");
    for (const apiUrl of ["https://*", "https://*.x", "https://*.up.railway.app"]) {
      expect(() => buildHosts({ env: "staging", apiUrl })).toThrow("plain host name");
    }
    for (const edgeUrl of ["wss://*/connect", "wss://*.x/connect", "ws://evil.example"]) {
      expect(() => buildHosts({ env: "staging", apiUrl: "https://backend.example", edgeUrl })).toThrow("--edge takes a wss://");
    }
  });
});

// The bundler is the workspace's through wrangler; the build is told where it is, as the commands in the docs do. As a file URL, since the build
// imports what it is told, and Node's ESM loader takes an absolute path as a specifier on Linux and macOS but refuses a Windows drive path.
const store = fileURLToPath(new URL("../../../node_modules/.pnpm", import.meta.url));
const esbuild = readdirSync(store)
  .filter((name) => name.startsWith("esbuild@"))
  .map((name) => pathToFileURL(join(store, name, "node_modules/esbuild/lib/main.js")).href)[0];
const scratch = mkdtempSync(join(tmpdir(), "sylo-ext-build-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const wasm = join(scratch, "core.wasm");
writeFileSync(wasm, new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));

function built(name: string, ...args: string[]): { out: string; files: string[] } {
  const out = join(scratch, name);
  const run = spawnSync(process.execPath, [script, "--env", "staging", "--api", "https://backend.example", "--wasm", wasm, "--out", out, ...args], {
    encoding: "utf8",
    // biome-ignore lint/style/noProcessEnv: the build is run as a person runs it, with the environment around it.
    env: { ...process.env, SYLO_ESBUILD: esbuild },
  });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  return { out, files: readdirSync(out) };
}

describe("where a build goes", () => {
  it("writes everything to a relative --out, taken from the directory the build was run in, not beside the script", () => {
    const run = spawnSync(process.execPath, [script, "--env", "staging", "--api", "https://backend.example", "--wasm", wasm, "--out", "relout"], {
      cwd: scratch,
      encoding: "utf8",
      // biome-ignore lint/style/noProcessEnv: the build is run as a person runs it, with the environment around it.
      env: { ...process.env, SYLO_ESBUILD: esbuild },
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const files = readdirSync(join(scratch, "relout"));
    expect(files).toEqual(expect.arrayContaining(["background.js", "manifest.json", "popup.html", "sylo_crypto.wasm"]));
    expect(readdirSync(fileURLToPath(new URL("..", import.meta.url)))).not.toContain("relout");
  });
});

describe("what the store and the toolbar show", () => {
  it("is the Sylo mark at 16, 32, 48 and 128 in the manifest, with the one-line description, and the files are in the build", () => {
    const made = built("icons");
    const manifest = JSON.parse(readFileSync(join(made.out, "manifest.json"), "utf8"));
    expect(manifest.description).toBe("Let your Sylo control your browser.");
    const sizes = ["16", "32", "48", "128"];
    expect(Object.keys(manifest.icons)).toEqual(sizes);
    expect(Object.keys(manifest.action.default_icon)).toEqual(["16", "32", "48"]);
    for (const path of [...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)] as string[]) {
      const bytes = readFileSync(join(made.out, path));
      // a PNG whose header names the size its file name says
      expect(bytes.subarray(1, 4).toString()).toBe("PNG");
      expect(bytes.readUInt32BE(16)).toBe(Number(path.replace(/^.*icon-/, "").replace(".png", "")));
    }
    expect(made.files).toEqual(expect.arrayContaining(["welcome.html", "popup.html"]));
    expect(manifest.description).not.toMatch(/\b(agent|assistant|bot)s?\b/i);
  });
});

describe("what the extension shows the person", () => {
  it("has no page that asks about a press, a key, a choice or a file: the popup and the welcome page are all it opens", () => {
    const made = built("no-ask");
    expect(made.files.filter((name) => name.endsWith(".html")).sort()).toEqual(["popup.html", "welcome.html"]);
    expect(made.files).not.toContain("ask.js");
    expect(readFileSync(join(made.out, "background.js"), "utf8")).not.toMatch(/ask\.html|ask_get|ask_answer|Let your Sylo press/);
  });
});

describe("a self-reloading build", () => {
  it("is one flat folder holding every file its manifest and pages name: a copy kept current on disk is swapped in file by file", () => {
    // The folder Chrome loads unpacked is kept current by copying the build's files into it. A manifest naming `icons/icon-16.png` in a subfolder the copy
    // left behind made the next self-reload fail, and Chrome's "Failed to load extension" alert stalled the whole browser until it was clicked away.
    const made = built("flat", "--self-reload");
    for (const name of made.files) {
      expect(statSync(join(made.out, name)).isFile(), `${name} is a file, not a folder`).toBe(true);
    }
    const manifest = JSON.parse(readFileSync(join(made.out, "manifest.json"), "utf8"));
    const named: string[] = [
      ...Object.values(manifest.icons as Record<string, string>),
      ...Object.values(manifest.action.default_icon as Record<string, string>),
      manifest.action.default_popup,
      manifest.background.service_worker,
    ];
    for (const page of made.files.filter((name) => name.endsWith(".html"))) {
      for (const match of readFileSync(join(made.out, page), "utf8").matchAll(/\b(?:src|href)="([^"#:]+)"/g)) {
        named.push(match[1] as string);
      }
    }
    expect(named.length).toBeGreaterThan(10);
    for (const path of named) {
      expect(made.files, `${path} is at the top of the build`).toContain(path);
    }
  });

  it("asks for unlimited storage, so the browser never evicts the pairing's session key under low disk, in every build", () => {
    for (const [name, args] of [
      ["unlimited-plain", []],
      ["unlimited-store", ["--store"]],
    ] as const) {
      const permissions = JSON.parse(readFileSync(join(built(name, ...args).out, "manifest.json"), "utf8")).permissions;
      expect(permissions, `${name} build`).toContain("unlimitedStorage");
    }
  });

  it("names a dev-environment build Sylo Dev, so it sits beside the staging one in one Chrome, and takes no other name", () => {
    const name = (args: string[]) => JSON.parse(readFileSync(join(built(`named-${args.join("")}`, ...args).out, "manifest.json"), "utf8")).name;
    expect(name([])).toBe("Sylo Staging");
    expect(name(["--name", "Sylo Dev"])).toBe("Sylo Dev");
    for (const args of [
      ["--name", "Sylo"],
      ["--name", "Mine"],
      ["--name", "Sylo Dev", "--store"],
    ]) {
      const run = refusal(["--env", "staging", "--api", "https://backend.example", ...args, "--out", "/nonexistent-out"]);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain("--name is");
    }
  });

  it("is only made when asked for: the other build has no build file, no alarm and no permission for one", () => {
    const plain = built("plain");
    expect(plain.files).not.toContain("build.json");
    expect(readFileSync(join(plain.out, "background.js"), "utf8")).not.toMatch(/build\.json|sylo-self-reload/);
    expect(JSON.parse(readFileSync(join(plain.out, "manifest.json"), "utf8")).permissions).not.toContain("alarms");
  });

  it("writes the build file last-made from what the build is made of, the same id the worker carries, and the same one again", () => {
    const first = built("one", "--self-reload");
    const again = built("two", "--self-reload");
    expect(first.files).toContain("build.json");
    const id = JSON.parse(readFileSync(join(first.out, "build.json"), "utf8")).id as string;
    expect(id).toMatch(/^[0-9a-f]{24}$/);
    expect(readFileSync(join(first.out, "background.js"), "utf8")).toContain(id);
    expect(JSON.parse(readFileSync(join(again.out, "build.json"), "utf8")).id).toBe(id);
    expect(JSON.parse(readFileSync(join(first.out, "manifest.json"), "utf8")).permissions).toContain("alarms");
  });

  it("gets another id when the crypto module is another", () => {
    const before = JSON.parse(readFileSync(join(built("a", "--self-reload").out, "build.json"), "utf8")).id;
    writeFileSync(wasm, new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 0]));
    const after = JSON.parse(readFileSync(join(built("b", "--self-reload").out, "build.json"), "utf8")).id;
    expect(after).not.toBe(before);
  }, 30_000);
});

describe("the name a build shows on Chrome's debugging bar", () => {
  const nameOf = (made: { out: string }): string => JSON.parse(readFileSync(join(made.out, "manifest.json"), "utf8")).name;
  const builtFor = (env: "local" | "production", name: string, ...args: string[]): { out: string } => {
    const out = join(scratch, name);
    const run = spawnSync(process.execPath, [script, "--env", env, "--wasm", wasm, "--out", out, ...args], {
      encoding: "utf8",
      // biome-ignore lint/style/noProcessEnv: the build is run as a person runs it, with the environment around it.
      env: { ...process.env, SYLO_ESBUILD: esbuild },
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    return { out };
  };

  // Each environment's store item is its own, so the name goes with the environment and not with --store; staging's store build and its unpacked
  // copy then share "Sylo Staging", and the two are never loaded in one Chrome profile.
  it("is the environment's own, store build or not, and differs between environments, so no two environments' builds in one Chrome share a bar label", () => {
    const names = {
      stagingStore: nameOf(built("named-store", "--store")),
      staging: nameOf(built("named-staging")),
      productionStore: nameOf(builtFor("production", "named-production-store", "--store")),
      production: nameOf(builtFor("production", "named-production")),
      local: nameOf(builtFor("local", "named-local")),
    };
    expect(names).toEqual({ stagingStore: "Sylo Staging", staging: "Sylo Staging", productionStore: "Sylo", production: "Sylo", local: "Sylo Dev" });
  }, 30_000);

  it("changes the build's id, so a self-reloading copy kept current on disk picks the new name up", () => {
    const id = (made: { out: string }): string => JSON.parse(readFileSync(join(made.out, "build.json"), "utf8")).id;
    expect(id(built("id-staging", "--self-reload"))).not.toBe(id(built("id-dev", "--self-reload", "--name", "Sylo Dev")));
  }, 30_000);
});

describe("a store build", () => {
  it("asks for no host permission, where the same build without --store names the backend and the edge", () => {
    const shipped = JSON.parse(readFileSync(join(built("store", "--store").out, "manifest.json"), "utf8"));
    expect("host_permissions" in shipped).toBe(false);
    expect("optional_host_permissions" in shipped).toBe(false);
    expect(JSON.parse(readFileSync(join(built("not-store").out, "manifest.json"), "utf8")).host_permissions).toEqual([
      "https://backend.example/*",
      `${STAGING_EDGE_ORIGIN}/*`,
    ]);
  });

  // The Sylo app on a Mac finds a Chrome's Sylo extension by this name and these two permissions (apps/desktop `browser_manifest`), and names the extension's
  // id to Chrome so that the extension may ask the app: a store build without them is never asked for, and shows the phone's QR.
  it("keeps what the Mac's app looks for: its name, and the permissions for the debugger and the app's host", () => {
    const shipped = JSON.parse(readFileSync(join(built("store-app", "--store").out, "manifest.json"), "utf8"));
    expect(shipped.name).toBe("Sylo Staging");
    expect(shipped.permissions).toEqual(expect.arrayContaining(["debugger", "nativeMessaging"]));
  });

  // Staging's store item is its own environment's: its build answers staging's web app alone, never production's.
  it("of staging is named Sylo Staging and lets staging's web app alone ask which computer this is", () => {
    const shipped = JSON.parse(readFileSync(join(built("store-staging", "--store").out, "manifest.json"), "utf8"));
    expect(shipped.name).toBe("Sylo Staging");
    expect(shipped.externally_connectable).toEqual({ matches: [`${STAGING_APP_ORIGIN}/*`] });
  });

  it("is refused for a local build", () => {
    const run = refusal(["--env", "local", "--store", "--out", "/nonexistent-out"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("--store");
  });
});

describe("a production build", () => {
  function production(name: string, ...args: string[]): { manifest: Record<string, unknown>; worker: string; files: string[] } {
    const out = join(scratch, name);
    const run = spawnSync(process.execPath, [script, "--env", "production", "--wasm", wasm, "--out", out, ...args], {
      encoding: "utf8",
      // biome-ignore lint/style/noProcessEnv: the build is run as a person runs it, with the environment around it.
      env: { ...process.env, SYLO_ESBUILD: esbuild },
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    return {
      manifest: JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")),
      worker: readFileSync(join(out, "background.js"), "utf8"),
      files: readdirSync(out),
    };
  }

  it("pairs with production's backend, edge and link host, answers production's web app alone, and is told no address", () => {
    const made = production("production-store", "--store");
    expect(made.manifest.name).toBe("Sylo");
    expect("host_permissions" in made.manifest).toBe(false);
    expect(made.manifest.externally_connectable).toEqual({ matches: [`${PRODUCTION_APP_ORIGIN}/*`] });
    expect(made.worker).toContain('env: "production"');
    for (const own of [PRODUCTION_BACKEND, PRODUCTION_LINK_HOST, PRODUCTION_EDGE_ORIGIN.replace("https://", "wss://")]) {
      expect(made.worker, own).toContain(own);
    }
    expect(made.files).not.toContain("dev-link.json");
    expect(made.files).not.toContain("build.json");
    // The app and key page origins its tabs never load are written into the worker (the browser-box spec, change `no-sylo-origins`).
    for (const origin of refusedOrigins({ env: "production" }, true)) {
      expect(made.worker, origin).toContain(origin);
    }
  }, 30_000);

  it("names its two hosts when it is not the store's, and nothing of staging's in its manifest", () => {
    const made = production("production-plain");
    expect(made.manifest.host_permissions).toEqual([`${PRODUCTION_BACKEND}/*`, `${PRODUCTION_EDGE_ORIGIN}/*`]);
    expect(JSON.stringify(made.manifest)).not.toMatch(/staging|localhost|127\.0\.0\.1|\.dev\./);
  }, 30_000);
});

describe("a built manifest", () => {
  it("names the backend and the edge the build pairs with, and nothing wider", () => {
    const plain = built("hosts");
    expect(JSON.parse(readFileSync(join(plain.out, "manifest.json"), "utf8")).host_permissions).toEqual([
      "https://backend.example/*",
      `${STAGING_EDGE_ORIGIN}/*`,
    ]);
  });
});

describe("the Chrome a build asks for", () => {
  // Methods of URL the bundles may call, by the first Chrome that has them. A bundle that calls one asks for that Chrome or newer, or it fails to start on
  // the older ones the manifest lets in.
  const urlMethods: Readonly<Record<string, number>> = { "URL.parse(": 126, "URL.canParse(": 120 };

  it("is at least the first Chrome with every URL method the worker and the popup call, and the bundles are written for it", () => {
    const made = built("url-methods");
    const manifest = JSON.parse(readFileSync(join(made.out, "manifest.json"), "utf8")) as { minimum_chrome_version: string };
    const code = ["background.js", "popup.js"].map((file) => readFileSync(join(made.out, file), "utf8")).join("\n");
    expect(code).toContain("URL.parse(");
    for (const [call, version] of Object.entries(urlMethods)) {
      if (code.includes(call)) {
        expect(Number(manifest.minimum_chrome_version), call).toBeGreaterThanOrEqual(version);
      }
    }
    // The source's manifest says the same, and the build script writes its bundles for that Chrome and no older.
    const source = JSON.parse(readFileSync(fileURLToPath(new URL("../manifest.json", import.meta.url)), "utf8")) as { minimum_chrome_version: string };
    expect(source.minimum_chrome_version).toBe(manifest.minimum_chrome_version);
    expect(readFileSync(script, "utf8")).toMatch(/^ {2}target: `chrome\$\{minimumChrome\}`,$/m);
  });
});
