// The home folder kept between starts (the browser-box spec, rules 171 to 180), against the real crypto core and a stand-in for the edge's
// route: a backup sealed in parts and a restore into a fresh home, the names a backup leaves out, refusals that leave the home as it was,
// the cap, one backup or restore at a time, and the sign-in files counted. Where GNU tar isn't the `tar` found (Windows), a small archiver of
// the tests' own stands in for it; the tests of tar itself run where it is.

import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat as statOf, symlink, truncate, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Readable, Writable } from "node:stream";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type BoxHomeStatus, HOME_KEEP_MINOR, HOME_PART_BYTES, readBoxHomeBegun, readBoxHomeKey, readBoxHomeStatus } from "@sylo/protocol/box/ops";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CallEnded, type RunningCall } from "./calls.ts";
import { loadCore } from "./core.ts";
import { Home, type HomeOptions } from "./home.ts";
import { ArchiveFailed, type Archiver, tarArchiver } from "./home-archive.ts";
import { type HomeCore, homeCoreOf } from "./home-core.ts";
import { type TestSylo, testSylo } from "./home-sylo.ts";

const TOKEN = "home-call-token";
const GNU_TAR = process.platform !== "win32";
/** A folder's permissions hold for the tests' user: not on Windows, and not for root, who may move anything. */
const PERMISSIONS = process.platform !== "win32" && process.getuid?.() !== 0;

/** The edge's route as rule 173 has it, in memory: one object, its uploads in parts, and what each request did. */
class Route {
  token = TOKEN;
  mode: "backup" | "restore" = "backup";
  stored: Buffer | undefined;
  /** What a restore's read serves of the object: all of it, unless a test cuts or changes it. */
  serve: (stored: Buffer) => Buffer = (stored) => stored;
  /** Waited before a part is taken, so a backup lasts while a test looks at it. */
  partDelayMs = 0;
  /** A status a part is answered with instead of taking it. */
  partAnswer: number | undefined;
  readonly uploads = new Map<string, Map<number, Buffer>>();
  readonly dropped: string[] = [];
  readonly parts: number[] = [];
  #next = 1;
  #server: Server | undefined;
  origin = "";

  async listen(): Promise<void> {
    this.#server = createServer((request, response) => {
      // A client that goes away with its request half sent, as the box stopping mid-upload does, leaves the route nothing to answer.
      void bodyOf(request).then(
        async (body) => {
          const [code, answer] = await this.#answer(request, body);
          const bytes = answer === undefined || Buffer.isBuffer(answer) ? answer : Buffer.from(JSON.stringify(answer));
          response.writeHead(code, bytes === undefined ? {} : { "content-length": bytes.length }).end(bytes);
        },
        () => response.destroy(),
      );
    });
    await new Promise<void>((resolve) => this.#server?.listen(0, "127.0.0.1", resolve));
    this.origin = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  close(): Promise<void> {
    return new Promise((resolve) => (this.#server === undefined ? resolve() : this.#server.close(() => resolve())));
  }

  async #answer(request: IncomingMessage, body: Buffer): Promise<[number, (object | Buffer)?]> {
    if (request.headers.authorization !== `Bearer ${this.token}`) {
      return [401];
    }
    const path = (request.url ?? "").split("/").filter(Boolean).map(decodeURIComponent);
    if (request.method === "GET" && path.join("/") === "restore") {
      return this.#restore();
    }
    if (this.mode !== "backup") {
      return [409];
    }
    if (request.method === "POST" && path.join("/") === "backup") {
      const upload = `u-${this.#next++}`;
      this.uploads.set(upload, new Map());
      return [200, { upload }];
    }
    const upload = path[1] ?? "";
    const parts = this.uploads.get(upload);
    if (path[0] !== "backup" || parts === undefined) {
      return [404];
    }
    if (request.method === "PUT" && path.length === 3) {
      return this.#part(parts, Number(path[2]), body);
    }
    return this.#ended(`${request.method} ${path.slice(2).join("/")}`, upload, parts, body);
  }

  #ended(asked: string, upload: string, parts: Map<number, Buffer>, body: Buffer): [number, object?] {
    if (asked === "POST end") {
      const listed = (JSON.parse(body.toString("utf8")) as { parts: { n: number; etag: string }[] }).parts;
      this.stored = Buffer.concat(listed.map((part) => parts.get(part.n) ?? Buffer.alloc(0)));
      this.uploads.delete(upload);
      return [200, { size: this.stored.length }];
    }
    if (asked === "DELETE ") {
      this.uploads.delete(upload);
      this.dropped.push(upload);
      return [204];
    }
    return [404];
  }

  #restore(): [number, Buffer?] {
    if (this.mode !== "restore") {
      return [409];
    }
    return this.stored === undefined ? [404] : [200, this.serve(this.stored)];
  }

  async #part(parts: Map<number, Buffer>, n: number, body: Buffer): Promise<[number, object?]> {
    await new Promise((resolve) => setTimeout(resolve, this.partDelayMs));
    this.parts.push(body.length);
    if (this.partAnswer !== undefined) {
      return [this.partAnswer];
    }
    parts.set(n, body);
    return [200, { etag: `tag-${n}` }];
  }
}

function bodyOf(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

/** Whether a path is one of `excluded`, or under one, as tar's anchored excludes read them; a pattern ending in `*` is a prefix. */
function leftOut(path: string, excluded: readonly string[]): boolean {
  return excluded.some((each) => (each.endsWith("*") ? path.startsWith(each.slice(0, -1)) : path === each || path.startsWith(`${each}/`)));
}

/** The lines `lineArchiver` packs for `path` and what is under it, the paths it packed added to `packed`. */
async function* linesOf(home: string, path: string, excluded: readonly string[], packed: string[]): AsyncGenerator<Buffer> {
  if (leftOut(path, excluded)) {
    return;
  }
  const stat = await lstat(join(home, path));
  if (stat.isDirectory()) {
    packed.push(`${path}/`);
    yield Buffer.from(`${JSON.stringify({ path, kind: "dir" })}\n`);
    for (const name of await readdir(join(home, path))) {
      yield* linesOf(home, `${path}/${name}`, excluded, packed);
    }
  } else if (stat.isFile()) {
    packed.push(path);
    yield Buffer.from(`${JSON.stringify({ path, kind: "file", data: (await readFile(join(home, path))).toString("base64") })}\n`);
  }
}

/** Writes what `lineArchiver` packed into `folder`, leaving out what `excluded` names and any path with a `..` part. */
async function unpackLines(text: string, folder: string, excluded: readonly string[]): Promise<void> {
  for (const line of text.split("\n").filter(Boolean)) {
    const entry = JSON.parse(line) as { path: string; kind: string; data?: string };
    if (leftOut(entry.path, excluded) || entry.path.split("/").includes("..")) {
      continue;
    }
    if (entry.kind === "dir") {
      await mkdir(join(folder, entry.path), { recursive: true });
    } else {
      await writeFile(join(folder, entry.path), Buffer.from(entry.data ?? "", "base64"));
    }
  }
}

/**
 * An archiver of the tests' own, for where GNU tar isn't the `tar` found: one JSON line for each folder and file under the names given,
 * leaving out the paths and patterns it is given as tar's anchored excludes would. It keeps the paths it packed, so a test sees them.
 */
function lineArchiver(packed: string[] = []): Archiver {
  return {
    pack: (home, names, excluded) => {
      const output = Readable.from(
        (async function* () {
          for (const name of names) {
            yield* linesOf(home, name.toString("utf8"), excluded, packed);
          }
        })(),
      );
      const ended = new Promise<void>((resolve, reject) => {
        output.once("end", resolve);
        output.once("error", reject);
      });
      return { output, ended, kill: () => output.destroy() };
    },
    unpack: (folder, excluded) => {
      const chunks: Buffer[] = [];
      const done = Promise.withResolvers<void>();
      done.promise.catch(() => undefined);
      const input = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          chunks.push(chunk);
          callback();
        },
        final(callback) {
          unpackLines(Buffer.concat(chunks).toString("utf8"), folder, excluded).then(
            () => {
              callback();
              done.resolve();
            },
            (error: unknown) => {
              callback(error as Error);
              done.reject(error);
            },
          );
        },
      });
      return { input, ended: done.promise, kill: () => input.destroy() };
    },
  };
}

let core: HomeCore;
let sylo: TestSylo;
const route = new Route();
const folders: string[] = [];
const homes: Home[] = [];

beforeAll(async () => {
  core = homeCoreOf(await loadCore());
  sylo = await testSylo();
  await route.listen();
});

afterAll(async () => {
  await route.close();
});

afterEach(async () => {
  for (const home of homes.splice(0)) {
    await home.stop();
  }
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
  Object.assign(route, { token: TOKEN, mode: "backup", stored: undefined, partDelayMs: 0, partAnswer: undefined, serve: (stored: Buffer) => stored });
  route.parts.length = 0;
  route.dropped.length = 0;
});

async function newFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "sylo-home-test-"));
  folders.push(folder);
  return folder;
}

async function put(folder: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(folder, path, ".."), { recursive: true });
    // Whole or not at all: a file seen between its creation and its content is a second change to the sign-in watch, which looks every few ms.
    const staged = join(folder, `${path}.staged`);
    await writeFile(staged, text);
    await rename(staged, join(folder, path));
  }
}

async function started(folder: string, options: Partial<HomeOptions> = {}): Promise<Home> {
  const home = new Home({ core, folder, route: route.origin, archiver: GNU_TAR ? tarArchiver() : lineArchiver(), lookMs: 3_600_000, ...options });
  homes.push(home);
  await home.start();
  return home;
}

let calls = 0;
function call(op: string, args: Record<string, unknown> = {}, minor = 22): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 60_000, cancelled: new AbortController().signal, connection: 1, minor };
}

async function status(home: Home, minor = 22): Promise<BoxHomeStatus> {
  const said = readBoxHomeStatus(await home.call(call("home_status", {}, minor)));
  if (said === undefined) {
    throw new Error("home_status answered what rule 177 doesn't give");
  }
  return said;
}

/** Bytes that don't compress, so a sealed backup of them passes one part. */
const noise = (bytes: number): Buffer => randomBytes(bytes);

/** The home's status once its backup or restore ended. */
async function settled(home: Home, minor = 22): Promise<BoxHomeStatus> {
  for (let tries = 0; tries < 600; tries++) {
    const now = await status(home, minor);
    if (now.state !== "backing_up" && now.state !== "restoring") {
      return now;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the home's work never ended");
}

async function refusal(work: Promise<string>): Promise<{ outcome: string; code?: string; detail?: string }> {
  try {
    await work;
  } catch (error) {
    if (error instanceof CallEnded) {
      return {
        outcome: error.outcome,
        ...(error.code === undefined ? {} : { code: error.code }),
        ...(error.detail === undefined ? {} : { detail: error.detail }),
      };
    }
    throw error;
  }
  throw new Error("the call was carried out");
}

const backupArgs = () => ({ kem: sylo.workspace.kem, pk: encodeBase64url(sylo.workspace.pk), token: TOKEN });

/** A backup of `home` to the route, until it is kept: its status. */
async function backedUp(home: Home): Promise<Extract<BoxHomeStatus, { state: "backed_up" }>> {
  const begun = readBoxHomeBegun(await home.call(call("home_backup", backupArgs())));
  expect(begun).toBeDefined();
  const ended = await settled(home);
  if (ended.state !== "backed_up") {
    throw new Error(`the backup ended ${JSON.stringify(ended)}`);
  }
  expect(ended.backup).toBe(begun);
  return ended;
}

/** A restore into `home` of what the route holds, its header wrapped again by your Sylo to the home's new restore key. */
async function restoring(home: Home, kept: Extract<BoxHomeStatus, { state: "backed_up" }>): Promise<string> {
  route.mode = "restore";
  const key = readBoxHomeKey(await home.call(call("home_key")));
  if (key === undefined || route.stored === undefined) {
    throw new Error("no restore key, or nothing kept");
  }
  const header = sylo.rewrap(route.stored.subarray(0, kept.header), decodeBase64url(kept.backup) ?? new Uint8Array(), key);
  return home.call(call("home_restore", { header: encodeBase64url(header), token: TOKEN }));
}

async function tree(folder: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      found.push(relative(folder, path).replaceAll("\\", "/") + (entry.isDirectory() ? "/" : ""));
      if (entry.isDirectory()) {
        await walk(path);
      }
    }
  };
  await walk(folder);
  return found.sort();
}

const HOME = {
  "Sylo/notes.md": "kept between starts",
  "Sylo/deep/data.csv": "a,b\n1,2\n",
  ".claude/.credentials.json": '{"claudeAiOauth":"fake"}',
  ".claude.json": '{"oauthAccount":"fake"}',
  ".codex/auth.json": '{"tokens":"fake"}',
  ".config/app.conf": "setting=1",
  ".config/pulse/cookie": "the image's own",
  "profile/Cookies": "chrome's own",
  "box-downloads/a.pdf": "a download",
  "box-downloads-reads/b.pdf": "a read's download, mid-read",
  ".cache/pip/x": "a cache",
  ".npm/_logs/x": "npm's",
} as const;

describe("the home's backup and restore", () => {
  it("backs a home up in sealed parts, and a fresh home restored from it holds what it held but the left-out names", async () => {
    const packed: string[] = [];
    const from = await newFolder();
    await put(from, HOME);
    const backup = await started(from, { archiver: lineArchiver(packed) });
    expect(await status(backup)).toEqual({ state: "idle", signins: 0 });
    const kept = await backedUp(backup);
    expect(kept.size).toBe(route.stored?.length);
    expect(kept.header).toBeGreaterThan(0);
    expect(packed).toEqual(expect.arrayContaining(["Sylo/notes.md", ".claude/.credentials.json", ".claude.json", ".codex/auth.json", ".config/app.conf"]));
    for (const apart of ["profile", "box-downloads", "box-downloads-reads", ".cache", ".npm", ".config/pulse"]) {
      expect(packed.filter((path) => leftOut(path, [apart]))).toEqual([]);
    }
    // What the route holds is ciphertext: no word of the home's is in it.
    expect(route.stored?.includes("kept between starts")).toBe(false);

    const to = await newFolder();
    await put(to, { "profile/Own": "this box's chrome", ".config/pulse/live": "this start's", "Sylo/old.md": "goes", ".bashrc": "goes too" });
    const fresh = await started(to, { archiver: lineArchiver() });
    expect(readBoxHomeBegun(await restoring(fresh, kept))).toBe(kept.backup);
    expect(await settled(fresh)).toEqual({ state: "restored", backup: kept.backup, size: kept.size, signins: 0 });
    expect(await readFile(join(to, "Sylo/notes.md"), "utf8")).toBe("kept between starts");
    expect(await readFile(join(to, ".claude/.credentials.json"), "utf8")).toBe('{"claudeAiOauth":"fake"}');
    expect(await tree(to)).toEqual(
      [
        ".claude.json",
        ".claude/",
        ".claude/.credentials.json",
        ".codex/",
        ".codex/auth.json",
        ".config/",
        ".config/app.conf",
        ".config/pulse/",
        ".config/pulse/live",
        "Sylo/",
        "Sylo/deep/",
        "Sylo/deep/data.csv",
        "Sylo/notes.md",
        "profile/",
        "profile/Own",
      ].sort(),
    );
  });

  it("sends a backup larger than a part in parts of 8 MiB, the last with the rest", async () => {
    const from = await newFolder();
    await writeFile(join(from, "big.bin"), noise(9 * 1024 * 1024));
    const home = await started(from);
    const kept = await backedUp(home);
    expect(route.parts.length).toBe(2);
    expect(route.parts[0]).toBe(HOME_PART_BYTES);
    expect(route.parts[1]).toBe(kept.size - HOME_PART_BYTES);
  }, 30_000);

  it("leaves the home as it was when the backup comes back cut short or changed, and removes the restore's folder", async () => {
    const from = await newFolder();
    await put(from, HOME);
    const kept = await backedUp(await started(from));
    const to = await newFolder();
    await put(to, { "Sylo/mine.md": "this start's work" });
    const fresh = await started(to);
    const whole = route.stored ?? Buffer.alloc(0);
    for (const [serve, detail] of [
      [(stored: Buffer) => stored.subarray(0, stored.length - 40), "truncated"],
      [
        (stored: Buffer) =>
          Buffer.concat([stored.subarray(0, kept.header + 30), Buffer.from([(stored[kept.header + 30] ?? 0) ^ 1]), stored.subarray(kept.header + 31)]),
        undefined,
      ],
    ] as const) {
      route.serve = serve;
      route.stored = whole;
      await restoring(fresh, kept);
      const ended = await settled(fresh);
      expect(ended).toMatchObject({ state: "failed", op: "restore", code: "refused" });
      if (detail !== undefined) {
        expect(ended).toMatchObject({ detail });
      }
      expect(await tree(to)).toEqual(["Sylo/", "Sylo/mine.md"]);
    }
  });

  it("refuses a restore with no restore key, and a header your Sylo didn't wrap to that key", async () => {
    const from = await newFolder();
    await put(from, { "Sylo/a.md": "a" });
    const home = await started(from);
    const kept = await backedUp(home);
    const header = encodeBase64url(route.stored?.subarray(0, kept.header) ?? new Uint8Array());
    expect(await refusal(home.call(call("home_restore", { header, token: TOKEN })))).toEqual({ outcome: "refused", code: "not_found" });
    await home.call(call("home_key"));
    // The backup's own header is wrapped to the workspace scope, not to this restore key.
    expect(await refusal(home.call(call("home_restore", { header, token: TOKEN })))).toEqual({
      outcome: "refused",
      code: "bad_seal",
      detail: "wrong_recipient",
    });
  });

  it("runs one backup or restore at a time, and says how far it got", async () => {
    const from = await newFolder();
    await writeFile(join(from, "big.bin"), noise(9 * 1024 * 1024));
    route.partDelayMs = 400;
    const home = await started(from);
    await home.call(call("home_backup", backupArgs()));
    expect(await refusal(home.call(call("home_backup", backupArgs())))).toEqual({ outcome: "refused", code: "busy" });
    expect(await refusal(home.call(call("home_key")))).toEqual({ outcome: "refused", code: "busy" });
    expect(await status(home)).toMatchObject({ state: "backing_up" });
    const kept = await settled(home);
    expect(kept.state).toBe("backed_up");
  }, 30_000);

  it("ends a backup past the cap with too_large, keeping nothing and dropping its upload", async () => {
    const from = await newFolder();
    await put(from, HOME);
    const home = await started(from, { cap: 200 });
    await home.call(call("home_backup", backupArgs()));
    expect(await settled(home)).toEqual({ state: "failed", op: "backup", code: "too_large", signins: 0 });
    expect(route.stored).toBeUndefined();
    expect(route.dropped).toHaveLength(1);
  });

  it("reads the route's refusal of a part past its cap as too_large, and any other as the store's", async () => {
    const from = await newFolder();
    await put(from, { "Sylo/a.md": "a" });
    const home = await started(from);
    route.partAnswer = 413;
    await home.call(call("home_backup", backupArgs()));
    expect(await settled(home)).toMatchObject({ state: "failed", code: "too_large" });
    route.partAnswer = 503;
    await home.call(call("home_backup", backupArgs()));
    expect(await settled(home)).toMatchObject({ state: "failed", code: "store" });
    route.partAnswer = undefined;
    route.token = "another-token";
    await home.call(call("home_backup", backupArgs()));
    expect(await settled(home)).toMatchObject({ state: "failed", code: "store" });
    expect(route.stored).toBeUndefined();
  });

  it("fails a backup whose key the core refuses, and begins nothing", async () => {
    const home = await started(await newFolder());
    const answer = await refusal(home.call(call("home_backup", { ...backupArgs(), pk: encodeBase64url(new Uint8Array(32)) })));
    expect(answer).toMatchObject({ outcome: "failed", code: "failed" });
    expect(await status(home)).toEqual({ state: "idle", signins: 0 });
  });

  it("ends a backup under way as the box stops, dropping its upload", async () => {
    const from = await newFolder();
    await writeFile(join(from, "big.bin"), noise(9 * 1024 * 1024));
    route.partDelayMs = 2000;
    const home = await started(from);
    await home.call(call("home_backup", backupArgs()));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await home.stop();
    expect(await status(home)).toMatchObject({ state: "failed", op: "backup", code: "stopped" });
    expect(route.stored).toBeUndefined();
  }, 30_000);
});

/** The line archiver, but an extraction that takes its input and then fails as `failure` says. */
function failingUnpack(failure: () => Error): Archiver {
  const lines = lineArchiver();
  return {
    pack: lines.pack,
    unpack: () => {
      const ended = Promise.withResolvers<void>();
      ended.promise.catch(() => undefined);
      const input = new Writable({
        write: (_chunk, _encoding, callback) => callback(),
        final: (callback) => {
          callback();
          ended.reject(failure());
        },
      });
      return { input, ended: ended.promise, kill: () => input.destroy() };
    },
  };
}

const errno = (code: string): Error => Object.assign(new Error(`failed: ${code}`), { code });

describe("whose failure a restore's is (rule 177)", () => {
  it("tells the box's own failures from the archive's, and says them as the store's to a connection of before their minor", async () => {
    const from = await newFolder();
    await put(from, { "Sylo/a.md": "a" });
    const kept = await backedUp(await started(from, { archiver: lineArchiver() }));
    for (const [failure, code] of [
      [() => new ArchiveFailed("exit 2", "disk"), "disk"],
      [() => new ArchiveFailed("exit signal", "killed"), "killed"],
      [() => new ArchiveFailed("exit 2", "archive"), "archive"],
      [() => errno("ENOSPC"), "disk"],
      [() => errno("EIO"), "disk"],
      [() => errno("ZSTD_error_corruption_detected"), "archive"],
      [() => errno("ZSTD_error_memory_allocation"), "killed"],
      [() => new Error("something of the box's own"), "killed"],
    ] as const) {
      const to = await newFolder();
      await put(to, { "Sylo/mine.md": "this start's work" });
      const home = await started(to, { archiver: failingUnpack(failure) });
      await restoring(home, kept);
      expect(await settled(home, HOME_KEEP_MINOR), code).toEqual({ state: "failed", op: "restore", code, signins: 0 });
      const before = code === "disk" || code === "killed" ? "store" : code;
      expect(await status(home, HOME_KEEP_MINOR - 1), code).toEqual({ state: "failed", op: "restore", code: before, signins: 0 });
      expect(await tree(to), code).toEqual(["Sylo/", "Sylo/mine.md"]);
    }
  });

  it("ends a swap that fails part way with swap, and puts back the sign-in made in this start, to keep again at the next try", async () => {
    const from = await newFolder();
    // A home whose `.config` is a file: the image's `.config/pulse`, which a restore keeps, has nowhere to go back to.
    await put(from, { "Sylo/a.md": "a", ".config": "a file", ".claude/.credentials.json": "the backup's" });
    const kept = await backedUp(await started(from, { archiver: lineArchiver() }));
    const to = await newFolder();
    await put(to, { ".config/pulse/live": "this start's" });
    const home = await started(to, { archiver: lineArchiver(), lookMs: 20 });
    await put(to, { ".claude/.credentials.json": "signed in this start" });
    for (let tries = 0; tries < 500 && (await status(home)).signins === 0; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await restoring(home, kept);
    expect(await settled(home, HOME_KEEP_MINOR)).toEqual({ state: "failed", op: "restore", code: "swap", signins: 1 });
    expect(await status(home)).toMatchObject({ code: "store" });
    expect(await readFile(join(to, ".claude/.credentials.json"), "utf8")).toBe("signed in this start");
    // The next try swaps the whole backup in over the mixed home, and keeps the same sign-in again.
    await restoring(home, kept);
    expect(await settled(home, HOME_KEEP_MINOR)).toMatchObject({ state: "restored" });
    expect(await readFile(join(to, ".claude/.credentials.json"), "utf8")).toBe("signed in this start");
    expect(await readFile(join(to, "Sylo/a.md"), "utf8")).toBe("a");
  });
});

describe.skipIf(!PERMISSIONS)("a home with a folder the box's user may not move", () => {
  // The image may make a folder of the home as root, such as one the X server's log sits in: the restore can't move it aside, so it takes the
  // backup's names into it one by one, as far as the user may write in it, and leaves the rest of it as it is.
  it("takes the backup's names into it as far as it may, and restores the rest of the home", async () => {
    const from = await newFolder();
    await put(from, { "Sylo/notes.md": "kept between starts", ".local/share/notes/kept.md": "from the backup", ".local/top.md": "can't go in" });
    const kept = await backedUp(await started(from));
    const to = await newFolder();
    await put(to, { ".local/share/xorg/Xorg.0.log": "this start's", ".local/share/old/gone.md": "goes", "Sylo/old.md": "goes too" });
    await chmod(join(to, ".local"), 0o555);
    try {
      const fresh = await started(to);
      await restoring(fresh, kept);
      expect(await settled(fresh)).toMatchObject({ state: "restored" });
      expect(await tree(to)).toEqual(
        [
          ".local/",
          ".local/share/",
          ".local/share/notes/",
          ".local/share/notes/kept.md",
          ".local/share/xorg/",
          ".local/share/xorg/Xorg.0.log",
          "Sylo/",
          "Sylo/notes.md",
        ].sort(),
      );
    } finally {
      await chmod(join(to, ".local"), 0o755);
    }
  });
});

describe("the sign-in files", () => {
  it("counts each look that finds a sign-in file changed, and a sign-in made before a restore stays as the home had it", async () => {
    const from = await newFolder();
    await put(from, HOME);
    const kept = await backedUp(await started(from));

    const to = await newFolder();
    const home = await started(to, { lookMs: 20 });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect((await status(home)).signins).toBe(0);
    await put(to, { ".claude/.credentials.json": '{"claudeAiOauth":"signed in this start"}' });
    for (let tries = 0; tries < 500 && (await status(home)).signins === 0; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect((await status(home)).signins).toBe(1);
    await put(to, { ".codex/auth.json": "made" });
    for (let tries = 0; tries < 500 && (await status(home)).signins === 1; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect((await status(home)).signins).toBe(2);

    await restoring(home, kept);
    expect(await settled(home)).toMatchObject({ state: "restored", signins: 2 });
    expect(await readFile(join(to, ".claude/.credentials.json"), "utf8")).toBe('{"claudeAiOauth":"signed in this start"}');
    expect(await readFile(join(to, ".codex/auth.json"), "utf8")).toBe("made");
    expect(await readFile(join(to, "Sylo/notes.md"), "utf8")).toBe("kept between starts");
    // The swap's own writes are no change.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await status(home)).signins).toBe(2);
  });
});

describe.skipIf(process.platform !== "linux")("GNU tar's sparse files and its failures, on Linux as in the box", () => {
  it("backs up a sparse file of 200 GB as the little it holds, and restores it sparse", async () => {
    const from = await newFolder();
    await put(from, { "Sylo/a.md": "a" });
    await writeFile(join(from, "huge"), "");
    await truncate(join(from, "huge"), 200 * 1024 ** 3);
    const kept = await backedUp(await started(from));
    expect(kept.size).toBeLessThan(1024 * 1024);
    const to = await newFolder();
    const fresh = await started(to);
    await restoring(fresh, kept);
    expect(await settled(fresh)).toMatchObject({ state: "restored" });
    const restored = await statOf(join(to, "huge"));
    expect(restored.size).toBe(200 * 1024 ** 3);
    expect(restored.blocks * 512).toBeLessThan(1024 * 1024);
  }, 30_000);

  it("puts a sign-in back through no link the backup laid down", async () => {
    const from = await newFolder();
    await put(from, { "elsewhere/x": "x", "Sylo/a.md": "a" });
    await symlink("elsewhere", join(from, ".claude"));
    await put(from, { ".codex/auth.json": "the backup's" });
    await symlink(join(from, "outside"), join(from, ".codex/auth.json.sylo-home-put"));
    const kept = await backedUp(await started(from));
    const to = await newFolder();
    const home = await started(to, { lookMs: 20 });
    await put(to, { ".claude/.credentials.json": "signed in this start", ".codex/auth.json": "signed in this start" });
    for (let tries = 0; tries < 500 && (await status(home)).signins === 0; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await restoring(home, kept);
    expect(await settled(home)).toMatchObject({ state: "restored" });
    // `.claude` is the backup's link: no file goes through it. The part's name held a link: it is made new, and the file put back over it.
    expect((await lstat(join(to, ".claude"))).isSymbolicLink()).toBe(true);
    expect(await readdir(join(to, "elsewhere"))).toEqual(["x"]);
    expect(await readFile(join(to, ".codex/auth.json"), "utf8")).toBe("signed in this start");
    await expect(lstat(join(from, "outside"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);
});

describe.skipIf(!GNU_TAR)("the home's backup and restore with GNU tar", () => {
  it("keeps folders, files, links and modes, and leaves the left-out names out of the archive and untouched by the restore", async () => {
    const from = await newFolder();
    await put(from, HOME);
    await writeFile(join(from, "Sylo/run.sh"), "#!/bin/sh\necho hi\n", { mode: 0o755 });
    await symlink("notes.md", join(from, "Sylo/link.md"));
    const kept = await backedUp(await started(from));
    const to = await newFolder();
    await put(to, { "profile/Own": "this box's chrome", ".config/pulse/live": "this start's", ".cache/mine": "this start's cache" });
    const fresh = await started(to);
    await restoring(fresh, kept);
    expect(await settled(fresh)).toMatchObject({ state: "restored" });
    expect(await readFile(join(to, "Sylo/link.md"), "utf8")).toBe("kept between starts");
    expect((await lstat(join(to, "Sylo/link.md"))).isSymbolicLink()).toBe(true);
    expect((await lstat(join(to, "Sylo/run.sh"))).mode & 0o777).toBe(0o755);
    expect(await tree(to)).toEqual(
      [
        ".cache/",
        ".cache/mine",
        ".claude.json",
        ".claude/",
        ".claude/.credentials.json",
        ".codex/",
        ".codex/auth.json",
        ".config/",
        ".config/app.conf",
        ".config/pulse/",
        ".config/pulse/live",
        "Sylo/",
        "Sylo/deep/",
        "Sylo/deep/data.csv",
        "Sylo/link.md",
        "Sylo/notes.md",
        "Sylo/run.sh",
        "profile/",
        "profile/Own",
      ].sort(),
    );
  });
});
