import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, inflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reportingState, scrubbed } from "../src/core/errors/options.ts";
import {
  type Bundle,
  debugIdOf,
  dotenv,
  embeddedBundle,
  glitchtipFrom,
  main,
  ORGANIZATION,
  probeEvent,
  probeTarget,
  sendEvent,
  standIn,
  updateBundles,
  upload,
} from "./sourcemaps.mts";

const APP = fileURLToPath(new URL("..", import.meta.url));
const DEBUG_ID = "8b095663-6074-48b9-98c7-355a231aa3c3";
const DSN = "https://publickey@example-1a2b.up.railway.app/7";
/** Hermes bytecode starts with this magic number; the rest stands in for a bundle sentry-cli can't read a debug id from. */
const HBC = Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f, 0, 1, 2, 3]);

/** A map whose first line runs through a library, then the app's own code at column 3 (`E` moves 2 columns on, `C` one more and a source on). */
function sourceMap(extra: object = { debugId: DEBUG_ID }): object {
  return {
    version: 3,
    sources: ["/node_modules/react-native/index.js", "/apps/app/src/core/errors/reporting.ts"],
    sourcesContent: ["module.exports = {};", "export function reportError() {}\nreportError();"],
    names: [],
    mappings: "AAAA,E,CCCC;AAAA",
    ...extra,
  };
}

let root: string;

function write(path: string, contents: string | Buffer): string {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, contents);
  return full;
}

function output(): { readonly text: () => string; write(text: string): void } {
  let text = "";
  return {
    text: () => text,
    write: (chunk: string) => {
      text += chunk;
    },
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sourcemaps-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("where uploads go", () => {
  it("is our GlitchTip only, on exactly the hosts the app sends its events to", () => {
    const dsns = [
      DSN,
      "https://publickey@errors.sylo.im/7",
      "https://publickey@o0.ingest.sentry.io/7",
      "https://publickey@a.example.up.railway.app/7",
      "http://publickey@errors.sylo.im/7",
      "https://errors.sylo.im/7",
      "https://publickey@errors.sylo.im:8443/7",
      "https://publickey@errors.sylo.im/7?x=1",
      "https://publickey@errors.sylo.im/projects",
      "not a dsn",
      "",
    ];
    for (const env of ["staging", "production"]) {
      for (const dsn of dsns) {
        expect(glitchtipFrom(dsn, env) !== undefined, `${dsn} on ${env}`).toBe(reportingState(dsn, env) === "on");
      }
    }
    expect(glitchtipFrom(DSN, "staging")).toEqual({ origin: "https://example-1a2b.up.railway.app", projectId: "7", key: "publickey" });
  });

  it("reads the build's settings from the .env the ship script writes", () => {
    const text = `EXPO_PUBLIC_SYLO_ENV=staging\r\nEXPO_PUBLIC_GLITCHTIP_DSN=${DSN}\n# a note\n\nlower=x\nEXPO_PUBLIC_SYLO_RELEASE=\n`;
    expect(dotenv(text)).toEqual({ EXPO_PUBLIC_SYLO_ENV: "staging", EXPO_PUBLIC_GLITCHTIP_DSN: DSN, EXPO_PUBLIC_SYLO_RELEASE: "" });
  });
});

describe("the bundles and their debug ids", () => {
  it("takes a map's debug id as Expo or Sentry's tools write it, and nothing else", () => {
    expect(debugIdOf({ debugId: DEBUG_ID })).toBe(DEBUG_ID);
    expect(debugIdOf({ debug_id: DEBUG_ID.toUpperCase() })).toBe(DEBUG_ID);
    expect(debugIdOf({ debugId: "not an id" })).toBeUndefined();
    expect(debugIdOf("text")).toBeUndefined();
  });

  it("finds each update bundle expo export wrote for the platform, with its map, and counts those whose map names no debug id", () => {
    const file = write("dist/_expo/static/js/android/index-abc.hbc", HBC);
    write("dist/_expo/static/js/android/index-abc.hbc.map", JSON.stringify(sourceMap()));
    write("dist/_expo/static/js/android/index-def.hbc", HBC);
    write("dist/_expo/static/js/android/index-def.hbc.map", JSON.stringify(sourceMap({})));
    write("dist/_expo/static/js/ios/index-123.hbc", HBC);
    expect(updateBundles(join(root, "dist"), "android")).toEqual({ bundles: [{ file, map: `${file}.map`, debugId: DEBUG_ID }], withoutId: 1 });
    expect(updateBundles(join(root, "dist"), "ios")).toEqual({ bundles: [], withoutId: 1 });
  });

  it("gives an Android build's composed map the bundler's debug id, which React Native's composing drops, beside a copy of its bundle", () => {
    expect(embeddedBundle(root, "android", undefined)).toBeUndefined();
    write("android/app/build/generated/assets/react/release/index.android.bundle", HBC);
    write("android/app/build/generated/sourcemaps/react/release/index.android.bundle.map", JSON.stringify(sourceMap({ x_facebook_sources: [null, null] })));
    write("android/app/build/intermediates/sourcemaps/react/release/index.android.bundle.packager.map", JSON.stringify(sourceMap()));
    const bundle = embeddedBundle(root, "android", "dist/embedded/main.jsbundle.map");
    const file = join(root, "dist/embedded/index.android.bundle");
    expect(bundle).toEqual({ file, map: `${file}.map`, debugId: DEBUG_ID });
    expect(readFileSync(file)).toEqual(HBC);
    expect(JSON.parse(readFileSync(`${file}.map`, "utf8"))).toEqual(sourceMap({ x_facebook_sources: [null, null], debugId: DEBUG_ID }));
  });

  it("takes an iOS build's bundle and map from where the composing step left them, at SOURCEMAP_FILE", () => {
    write("dist/embedded/main.jsbundle.map", JSON.stringify(sourceMap()));
    expect(embeddedBundle(root, "ios", "dist/embedded/main.jsbundle.map")).toBeUndefined();
    const file = write("dist/embedded/main.jsbundle", HBC);
    expect(embeddedBundle(root, "ios", "dist/embedded/main.jsbundle.map")).toEqual({ file, map: `${file}.map`, debugId: DEBUG_ID });
  });
});

describe("the bundle's stand-in", () => {
  it("is a file of each bundle's own, naming its debug id and its map, never the empty file sentry-cli makes of Hermes bytecode", () => {
    const other = "0f6c7a2e-3b1d-4c5e-8f9a-1b2c3d4e5f60";
    expect(standIn("index-abc.hbc", DEBUG_ID)).toBe(`//# debugId=${DEBUG_ID}\n//# sourceMappingURL=index-abc.hbc.map\n`);
    expect(standIn("index-abc.hbc", DEBUG_ID)).not.toBe(standIn("index-abc.hbc", other));
  });
});

describe("the probe", () => {
  it("names the first column of the bundle that the map traces to the app's own code", () => {
    expect(probeTarget(sourceMap() as Parameters<typeof probeTarget>[0])).toEqual({ column: 3, source: "/apps/app/src/core/errors/reporting.ts", line: 2 });
    expect(probeTarget({ sources: ["/node_modules/x.js"], mappings: "AAAA;ACAA" })).toBeUndefined();
  });

  it("is an event the app's own scrubber passes whole: content-free, with the frame and the bundle's debug id", () => {
    const event = probeEvent({ platform: "ios", debugId: DEBUG_ID, column: 41, env: "staging", release: "abc1234" });
    expect(event.exception.values.map((value) => value.stacktrace.frames)).toEqual([
      [{ function: "probe", filename: "app:///main.jsbundle", lineno: 1, colno: 42, in_app: true }],
    ]);
    expect(event.debug_meta).toEqual({ images: [{ type: "sourcemap", code_file: "app:///main.jsbundle", debug_id: DEBUG_ID }] });
    expect(scrubbed(event)).toEqual({ ...event, type: undefined });
  });

  it("goes to the DSN's project with its public key, as an SDK's event does", async () => {
    const asked: { url: string; init: RequestInit | undefined }[] = [];
    const send = async (url: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(url), init });
      return Response.json({ id: "f".repeat(32) });
    };
    const glitchtip = glitchtipFrom(DSN, "staging");
    expect(glitchtip).toBeDefined();
    if (glitchtip !== undefined) {
      expect(await sendEvent(glitchtip, { level: "error" }, send as typeof fetch)).toBe("f".repeat(32));
    }
    expect(asked.map(({ url }) => url)).toEqual(["https://example-1a2b.up.railway.app/api/7/store/"]);
    expect(new Headers(asked[0]?.init?.headers).get("x-sentry-auth")).toContain("sentry_key=publickey");
  });

  it("takes only a DSN of ours, a platform, a debug id and a column", async () => {
    const run = (args: string[]) => {
      const out = output();
      const err = output();
      const send = async () => Response.json({ id: "a".repeat(32) });
      return main(["probe", ...args], { environ: {}, cwd: root, out, err, send: send as typeof fetch }).then((code) => ({ code, out: out.text() }));
    };
    const good = ["--dsn", DSN, "--platform", "android", "--debug-id", DEBUG_ID, "--column", "12"];
    expect(await run(good)).toEqual({ code: 0, out: expect.stringContaining("a".repeat(32)) });
    expect((await run([...good.slice(0, 6), "--column=-1"])).code).toBe(2);
    expect((await run(["--dsn", "https://k@example.com/7", ...good.slice(2)])).code).toBe(2);
    expect((await run([...good, "--release", "a b"])).code).toBe(2);
    expect((await run([...good, "--other", "x"])).code).toBe(1);
  });
});

describe("main", () => {
  async function ship(command: string[], environ: Record<string, string>) {
    const out = output();
    const err = output();
    const code = await main(command, { environ, cwd: root, out, err });
    return { code, out: out.text(), err: err.text() };
  }

  it("uploads nothing without the token, says so, and never fails the ship or the build", async () => {
    write("dist/_expo/static/js/android/index-abc.hbc", HBC);
    write("dist/_expo/static/js/android/index-abc.hbc.map", JSON.stringify(sourceMap()));
    const settings = { EXPO_PUBLIC_GLITCHTIP_DSN: DSN, EXPO_PUBLIC_SYLO_ENV: "staging", GITHUB_ACTIONS: "true" };
    const update = await ship(["update", "android"], settings);
    expect(update).toEqual({ code: 0, out: "", err: expect.stringMatching(/^::notice::There's no GlitchTip upload token/) });
    const build = await ship(["build"], { ...settings, EAS_BUILD_PLATFORM: "ios" });
    expect(build).toEqual({ code: 0, out: "", err: expect.stringContaining("no GlitchTip upload token") });
  });

  it("uploads nowhere but our GlitchTip, and needs the environment the bundle was built for", async () => {
    for (const settings of [
      { EXPO_PUBLIC_GLITCHTIP_DSN: "https://publickey@o0.ingest.sentry.io/7", EXPO_PUBLIC_SYLO_ENV: "staging" },
      { EXPO_PUBLIC_GLITCHTIP_DSN: DSN, EXPO_PUBLIC_SYLO_ENV: "production" },
      { EXPO_PUBLIC_GLITCHTIP_DSN: DSN },
    ]) {
      const shipped = await ship(["update", "ios"], { ...settings, GLITCHTIP_UPLOAD_TOKEN: "token" });
      expect(shipped, JSON.stringify(settings)).toEqual({ code: 0, out: "", err: expect.stringContaining("isn't our GlitchTip's") });
    }
  });

  it("takes a build's settings from the .env its upload carried, and says when the build left nothing to upload", async () => {
    write(".env", `EXPO_PUBLIC_SYLO_ENV=staging\nEXPO_PUBLIC_GLITCHTIP_DSN=${DSN}\n`);
    const built = await ship(["build"], { EAS_BUILD_PLATFORM: "android", GLITCHTIP_UPLOAD_TOKEN: "token" });
    expect(built).toEqual({ code: 0, out: "", err: "warning: the android build left no bundle with a map that names its debug id\n" });
    expect((await ship(["build"], { GLITCHTIP_UPLOAD_TOKEN: "token" })).err).toContain("EAS_BUILD_PLATFORM");
    expect((await ship(["update", "web"], {})).code).toBe(2);
  });

  it("reads a production build's token under production's own name alone, and a staging build never reads that one", async () => {
    const productions = "https://publickey@errors.sylo.im/7";
    write(".env", `EXPO_PUBLIC_SYLO_ENV=production\nEXPO_PUBLIC_GLITCHTIP_DSN=${productions}\n`);
    const withStagings = await ship(["build"], { EAS_BUILD_PLATFORM: "ios", GLITCHTIP_UPLOAD_TOKEN: "token" });
    expect(withStagings).toEqual({ code: 0, out: "", err: expect.stringContaining("no GlitchTip upload token") });
    const withItsOwn = await ship(["build"], { EAS_BUILD_PLATFORM: "ios", PRODUCTION_GLITCHTIP_UPLOAD_TOKEN: "token" });
    expect(withItsOwn).toEqual({ code: 0, out: "", err: "warning: the ios build left no bundle with a map that names its debug id\n" });
    write(".env", `EXPO_PUBLIC_SYLO_ENV=staging\nEXPO_PUBLIC_GLITCHTIP_DSN=${DSN}\n`);
    const staging = await ship(["build"], { EAS_BUILD_PLATFORM: "ios", PRODUCTION_GLITCHTIP_UPLOAD_TOKEN: "token" });
    expect(staging.err).toContain("no GlitchTip upload token");
  });
});

/** The files of a zip archive, by name: stored or deflated, as sentry-cli writes an artifact bundle. */
function unzip(archive: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = archive.readUInt32LE(end + 16);
  for (let index = 0; index < archive.readUInt16LE(end + 10); index += 1) {
    const method = archive.readUInt16LE(at + 10);
    const size = archive.readUInt32LE(at + 20);
    const nameLength = archive.readUInt16LE(at + 28);
    const local = archive.readUInt32LE(at + 42);
    const name = archive.toString("utf8", at + 46, at + 46 + nameLength);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const data = archive.subarray(start, start + size);
    files.set(name, method === 8 ? inflateRawSync(data) : data);
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return files;
}

function body(request: IncomingMessage): Promise<Buffer> {
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => done(Buffer.concat(chunks)));
  });
}

const API = `/api/0/organizations/${ORGANIZATION}`;
/** What GlitchTip 6.2 answers about its chunk upload, beside its address: what it accepts, artifact bundles included, and in what sizes. */
const CHUNK_UPLOAD = {
  chunkSize: 32 * 1024 * 1024,
  chunksPerRequest: 1,
  maxRequestSize: 32 * 1024 * 1024,
  maxFileSize: 2 ** 31,
  concurrency: 1,
  hashAlgorithm: "sha1",
  compression: ["gzip"],
  accept: ["debug_files", "release_files", "pdbs", "sources", "artifact_bundles", "proguard"],
};

interface FakeGlitchTip {
  readonly server: Server;
  /** Each request's method and path, and whether it carried the upload token. */
  readonly requests: string[];
  /** The artifact bundles assembled from the chunks. */
  readonly bundles: Buffer[];
}

/**
 * GlitchTip's side of an upload, as GlitchTip 6.2 serves it: the chunk upload's settings and the chunks, then the artifact bundle's assembly,
 * which answers with the chunks it still lacks. `refuse` answers every request as it would a token without the scope.
 */
function fakeGlitchtip(refuse = false): FakeGlitchTip {
  const chunks = new Map<string, Buffer>();
  const fake: FakeGlitchTip = { server: createServer(), requests: [], bundles: [] };
  const answer = (request: IncomingMessage, data: Buffer): { readonly status: number; readonly json: object | undefined } => {
    if (refuse) {
      return { status: 403, json: { detail: "Permission denied" } };
    }
    if (request.url === `${API}/chunk-upload/` && request.method === "GET") {
      const address = fake.server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      return { status: 200, json: { url: `http://127.0.0.1:${port}${API}/chunk-upload/`, ...CHUNK_UPLOAD } };
    }
    if (request.url === `${API}/chunk-upload/`) {
      storeChunks(request, data, chunks);
      return { status: 200, json: undefined };
    }
    if (request.url === `${API}/artifactbundle/assemble/`) {
      return { status: 200, json: assemble(data, chunks, fake.bundles) };
    }
    return { status: 404, json: {} };
  };
  fake.server.on("request", (request: IncomingMessage, response: ServerResponse) => {
    body(request)
      .then((data) => {
        fake.requests.push(`${request.method} ${request.url} ${request.headers.authorization === "Bearer upload-token" ? "token" : "no token"}`);
        const { status, json } = answer(request, data);
        response.writeHead(status, { "content-type": "application/json" });
        response.end(json === undefined ? "" : JSON.stringify(json));
      })
      .catch(() => response.end());
  });
  return fake;
}

/** An artifact bundle assembled from the chunks its request names, or the chunks still missing. */
function assemble(data: Buffer, chunks: ReadonlyMap<string, Buffer>, bundles: Buffer[]): object {
  const named = (JSON.parse(data.toString()) as { chunks: string[] }).chunks;
  const missing = named.filter((chunk) => !chunks.has(chunk));
  if (missing.length > 0) {
    return { state: "not_found", missingChunks: missing };
  }
  bundles.push(Buffer.concat(named.map((chunk) => chunks.get(chunk) ?? Buffer.alloc(0))));
  return { state: "created", missingChunks: [] };
}

/** The gzipped chunks of a multipart upload, kept by the SHA-1 of their contents as GlitchTip names them. */
function storeChunks(request: IncomingMessage, data: Buffer, chunks: Map<string, Buffer>): void {
  const boundary = `--${(request.headers["content-type"] ?? "").split("boundary=")[1] ?? ""}`;
  for (const part of data.toString("latin1").split(boundary).slice(1, -1)) {
    const chunk = gunzipSync(Buffer.from(part.slice(part.indexOf("\r\n\r\n") + 4, -2), "latin1"));
    chunks.set(createHash("sha1").update(chunk).digest("hex"), chunk);
  }
}

function listening(fake: FakeGlitchTip): Promise<string> {
  return new Promise((done) =>
    fake.server.listen(0, "127.0.0.1", () => {
      const address = fake.server.address();
      done(`http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`);
    }),
  );
}

describe("upload", () => {
  const fakes: FakeGlitchTip[] = [];

  afterEach(async () => {
    await Promise.all(fakes.splice(0).map((fake) => new Promise((done) => fake.server.close(done))));
  });

  it("sends the bundle's map as one artifact bundle, with the bundle's stand-in as its minified source, both under the map's debug id", async () => {
    const fake = fakeGlitchtip();
    fakes.push(fake);
    const url = await listening(fake);
    const file = write("dist/_expo/static/js/android/index-abc.hbc", HBC);
    write("dist/_expo/static/js/android/index-abc.hbc.map", JSON.stringify(sourceMap()));
    const bundle: Bundle = { file, map: `${file}.map`, debugId: DEBUG_ID };
    const out = output();
    expect(await upload({ url, organization: ORGANIZATION, project: "staging", token: "upload-token" }, bundle, out)).toBe(true);
    expect(fake.requests.every((request) => request.endsWith(" token"))).toBe(true);
    expect(fake.bundles).toHaveLength(1);
    const files = unzip(fake.bundles[0] ?? Buffer.alloc(0));
    const manifest = JSON.parse(files.get("manifest.json")?.toString() ?? "{}") as { org: string; release?: string; files: Record<string, { type?: string }> };
    expect(manifest.org).toBe(ORGANIZATION);
    expect(manifest.release).toBeUndefined();
    expect(Object.values(manifest.files)).toEqual(
      expect.arrayContaining([
        { type: "minified_source", url: "~/index-abc.hbc", headers: { "debug-id": DEBUG_ID, sourcemap: "index-abc.hbc.map" } },
        { type: "source_map", url: "~/index-abc.hbc.map", headers: { "debug-id": DEBUG_ID } },
      ]),
    );
    // sentry-cli would send the bytecode as an empty file, the same content as every other upload's.
    const minified = Object.entries(manifest.files).find(([, entry]) => entry.type === "minified_source")?.[0] ?? "";
    expect(files.get(minified)?.toString()).toBe(standIn("index-abc.hbc", DEBUG_ID));
    expect(readdirSync(dirname(file)).sort()).toEqual(["index-abc.hbc", "index-abc.hbc.map"]);
    expect(out.text()).not.toContain("upload-token");
  }, 60_000);

  it("says it didn't go when GlitchTip refuses it", async () => {
    const fake = fakeGlitchtip(true);
    fakes.push(fake);
    const url = await listening(fake);
    const file = write("main.jsbundle", HBC);
    write("main.jsbundle.map", JSON.stringify(sourceMap()));
    const target = { url, organization: ORGANIZATION, project: "staging", token: "upload-token" };
    expect(await upload(target, { file, map: `${file}.map`, debugId: DEBUG_ID }, output())).toBe(false);
    expect(fake.bundles).toEqual([]);
  }, 60_000);
});

describe("compose-source-maps.mjs", () => {
  const Script = join(APP, "scripts", "compose-source-maps.mjs");
  const OneSource = { sources: ["/apps/app/src/a.ts"], sourcesContent: ["const a = 1;"], names: [], mappings: "AAAA" };

  function compose(bundlerMap: object) {
    const bundler = write("build/main.jsbundle.packager.map", JSON.stringify({ version: 3, ...bundlerMap }));
    const hermes = write("Sylo.app/main.jsbundle.map", JSON.stringify({ version: 3, sources: ["main.jsbundle"], names: [], mappings: "AAAA" }));
    write("Sylo.app/main.jsbundle", HBC);
    const out = join(root, "dist/embedded/main.jsbundle.map");
    const result = spawnSync(process.execPath, [Script, bundler, hermes, "-o", out], { cwd: APP, encoding: "utf8" });
    return { status: result.status, stderr: result.stderr, out };
  }

  it("composes as React Native does, then keeps the bundler's debug id in the map and the Hermes bundle beside it", () => {
    const composed = compose({ ...OneSource, x_facebook_sources: [[{ names: ["<global>"], mappings: "AAA" }]], debugId: DEBUG_ID });
    expect(composed.status).toBe(0);
    const map = JSON.parse(readFileSync(composed.out, "utf8")) as Record<string, unknown>;
    expect(map).toMatchObject({ sources: ["/apps/app/src/a.ts"], debugId: DEBUG_ID });
    expect(map.x_facebook_sources).toBeDefined();
    expect(readFileSync(join(root, "dist/embedded/main.jsbundle"))).toEqual(HBC);
  });

  it("still composes when the bundler's map names no debug id, and warns that the map can't be matched", () => {
    const composed = compose(OneSource);
    expect(composed.status).toBe(0);
    expect(composed.stderr).toContain("names no debug id");
    expect(debugIdOf(JSON.parse(readFileSync(composed.out, "utf8")))).toBeUndefined();
  });

  it("fails the build when composing fails, as React Native's own script would", () => {
    const result = spawnSync(process.execPath, [Script, join(root, "missing.map"), join(root, "missing.map"), "-o", join(root, "out.map")], {
      cwd: APP,
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(existsSync(join(root, "out.map"))).toBe(false);
  });
});
