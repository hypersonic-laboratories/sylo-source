// The box's home folder kept between starts (the browser-box spec, rules 171 to 180). A backup archives the home but for what the box keeps
// apart, compresses it with zstd, has the core seal it in stretches to the `workspace` public key your Sylo names, and sends it to the edge's
// route in parts; a restore reads it back from the route through the core's opener into a folder of its own, swapped in only once the core
// finds the backup whole. The home's calls answer as they begin and the work goes on behind them, so they hold up no other line (rule 172).
// A failure says whose it is (rule 177): the backup's (`refused`, `archive`), which your Sylo lets go of, or the box's own (`disk`, `killed`,
// `swap`, `store`, `stopped`), after which it tries the same backup again.
// Nothing here is logged but sizes, durations and codes: no token, key, header, byte, upload id, tag or name of the home (rule 61).
import { once } from "node:events";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createZstdCompress, createZstdDecompress } from "node:zlib";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  HOME_KEEP_MINOR,
  HOME_LEFT_OUT,
  HOME_PART_BYTES,
  HOME_ROUTE,
  HOME_SEGMENT_BYTES,
  HOME_SIGNIN_FILES,
  HOME_STAGING_PREFIX,
  type HomeFailure,
  MAX_HOME_BACKUP_BYTES,
} from "@sylo/protocol/box/ops";
import { type BrokerLog, failed, type RunningCall, refused } from "./calls.ts";
import { ArchiveFailed, type Archiver, tarArchiver } from "./home-archive.ts";
import { CoreRefused, type HomeCore, type HomeOpening, type HomeRestoreKey, type HomeSealing } from "./home-core.ts";

/** How often the sign-in files are looked at (rule 178). */
export const LOOK_MS = 5000;
/** How long one request to the route may take: a part's, or the start of a restore's read. A restore's whole read gets `READ_MS`. */
const REQUEST_MS = 120_000;
const READ_MS = 60 * 60_000;
/** How long dropping an upload, and a stop's wait for the work to end, may take. */
const DROP_MS = 5000;
const STOP_MS = 10_000;
/** A core's code, as a status's `detail` carries it: a value token of up to 32 characters (rule 177). */
const DETAIL = /^(?=.{1,32}$)[a-z0-9]+(?:[-_][a-z0-9]+)*$/;

/** The left-out names at the top of the home, and those below it, which tar leaves out by path (rule 171). */
const LEFT_OUT_TOP: ReadonlySet<string> = new Set(HOME_LEFT_OUT.filter((path) => !path.includes("/")));
const LEFT_OUT_BELOW: readonly string[] = HOME_LEFT_OUT.filter((path) => path.includes("/"));
/** What an extraction leaves out: every left-out path, and the restore's own folders (rule 176, step 2). */
const EXTRACT_LEFT_OUT: readonly string[] = [...HOME_LEFT_OUT, `${HOME_STAGING_PREFIX}*`];

/** What `home_status` says of the home's line, without the sign-ins' count (rule 177). */
type Status =
  | { readonly state: "idle" }
  | { readonly state: "backing_up" | "restoring"; readonly bytes: number }
  | { readonly state: "backed_up"; readonly backup: string; readonly size: number; readonly header: number }
  | { readonly state: "restored"; readonly backup: string; readonly size: number }
  | { readonly state: "failed"; readonly op: "backup" | "restore"; readonly code: HomeFailure; readonly detail?: string };

/** Why a backup or a restore ended without its end. */
class HomeFailed extends Error {
  readonly code: HomeFailure;

  constructor(code: HomeFailure, options?: ErrorOptions) {
    super(`the home's work ended: ${code}`, options);
    this.name = "HomeFailed";
    this.code = code;
  }
}

interface Job {
  readonly abort: AbortController;
  readonly done: Promise<void>;
}

export interface HomeOptions {
  readonly core: HomeCore;
  /** The box's user's home, `/home/neko`. */
  readonly folder: string;
  /** The route's origin, `http://home.sylo.internal`; a test gives its own. */
  readonly route?: string;
  /** GNU tar by default; a test may stand in for it. */
  readonly archiver?: Archiver;
  readonly fetch?: typeof fetch;
  /** How often the sign-in files are looked at; `LOOK_MS` by default. */
  readonly lookMs?: number;
  /** The most a backup's bytes hold: `MAX_HOME_BACKUP_BYTES` (rule 179) by default; a test gives less. */
  readonly cap?: number;
  readonly log?: BrokerLog;
  readonly now?: () => number;
}

export class Home {
  readonly #core: HomeCore;
  readonly #folder: string;
  readonly #route: string;
  readonly #archiver: Archiver;
  readonly #fetch: typeof fetch;
  readonly #log: BrokerLog;
  readonly #now: () => number;
  readonly #signins: SigninWatch;
  readonly #cap: number;
  #state: Status = { state: "idle" };
  #job: Job | undefined;
  #key: HomeRestoreKey | undefined;
  /** The next number a restore's folder may take. */
  #folders = 1;

  constructor(options: HomeOptions) {
    this.#core = options.core;
    this.#folder = options.folder;
    this.#route = options.route ?? HOME_ROUTE;
    this.#archiver = options.archiver ?? tarArchiver();
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#log = options.log ?? (() => undefined);
    this.#now = options.now ?? Date.now;
    this.#signins = new SigninWatch(options.folder, options.lookMs ?? LOOK_MS);
    this.#cap = Math.min(options.cap ?? MAX_HOME_BACKUP_BYTES, MAX_HOME_BACKUP_BYTES);
  }

  /** At the box's start: a restore's folders a broker before this one left go, and the sign-in files are looked at from here (rule 178). */
  async start(): Promise<void> {
    for (const name of await readdir(this.#folder).catch(() => [])) {
      if (name.startsWith(HOME_STAGING_PREFIX)) {
        await rm(join(this.#folder, name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
    await this.#signins.start();
  }

  /** The box stops: the work under way ends `stopped`, a backup's upload dropped when it can be and a restore's folder removed. */
  async stop(): Promise<void> {
    this.#signins.stop();
    const job = this.#job;
    if (job !== undefined) {
      job.abort.abort();
      await Promise.race([job.done, new Promise((resolve) => setTimeout(resolve, STOP_MS).unref())]);
    }
    this.#key?.drop();
    this.#key = undefined;
  }

  /** The changes rule 178 has counted so far in this start. */
  get signins(): number {
    return this.#signins.count;
  }

  /** Carries out a call of the home's line. */
  async call(call: RunningCall): Promise<string> {
    switch (call.op) {
      case "home_backup":
        return this.#beginBackup(call);
      case "home_key":
        return this.#makeKey();
      case "home_restore":
        return this.#beginRestore(call);
      case "home_status":
        return JSON.stringify({ ...this.#stateFor(call.minor), signins: this.#signins.count });
      default:
        throw refused("unsupported");
    }
  }

  /**
   * The state as a connection of `minor` reads it: before `HOME_KEEP_MINOR` a failure of the box's own is `store`, which an edge of then tries
   * again, where it would let go of the backup at `archive`, its word for all of them, and read a code it doesn't know as no answer.
   */
  #stateFor(minor: number): Status {
    const state = this.#state;
    if (minor < HOME_KEEP_MINOR && state.state === "failed" && (state.code === "disk" || state.code === "killed" || state.code === "swap")) {
      return { ...state, code: "store" };
    }
    return state;
  }

  // Rule 174: the core begins the backup, which answers with its id; the archive, the sealing and the upload go on behind the answer.
  #beginBackup(call: RunningCall): string {
    if (this.#job !== undefined) {
      throw refused("busy");
    }
    let sealing: HomeSealing;
    try {
      sealing = this.#core.beginBackup(Number(call.args.kem), decodeBase64url(String(call.args.pk)) ?? new Uint8Array());
    } catch (error) {
      throw failed("failed", detailOf(error));
    }
    const token = String(call.args.token);
    this.#begin(
      "backup",
      (signal) => this.#backup(sealing, token, signal),
      () => sealing.drop(),
    );
    return JSON.stringify({ backup: encodeBase64url(sealing.backup) });
  }

  // Rule 175: a new restore key; the one before goes, as a restore uses the last.
  #makeKey(): string {
    if (this.#job !== undefined) {
      throw refused("busy");
    }
    this.#key?.drop();
    this.#key = undefined;
    try {
      this.#key = this.#core.makeRestoreKey();
    } catch (error) {
      throw failed("failed", detailOf(error));
    }
    return JSON.stringify({ kem: this.#key.kem, pk: encodeBase64url(this.#key.pk) });
  }

  // Rule 176, in rule 62's order: no key, then a header the key doesn't open, then a backup or restore under way.
  #beginRestore(call: RunningCall): string {
    const key = this.#key;
    if (key === undefined) {
      throw refused("not_found");
    }
    let opening: HomeOpening;
    try {
      opening = key.open(decodeBase64url(String(call.args.header)) ?? new Uint8Array());
    } catch (error) {
      throw refused("bad_seal", detailOf(error));
    }
    if (this.#job !== undefined) {
      opening.drop();
      throw refused("busy");
    }
    const token = String(call.args.token);
    this.#begin(
      "restore",
      (signal) => this.#restore(opening, token, signal),
      () => {
        opening.drop();
        key.drop();
        if (this.#key === key) {
          this.#key = undefined;
        }
      },
    );
    return JSON.stringify({ backup: encodeBase64url(opening.backup) });
  }

  /** Runs a backup or a restore behind its call's answer: its end, or why it ended without one, is what `home_status` says next. */
  #begin(op: "backup" | "restore", work: (signal: AbortSignal) => Promise<Status>, ended: () => void): void {
    const abort = new AbortController();
    const started = this.#now();
    this.#state = { state: op === "backup" ? "backing_up" : "restoring", bytes: 0 };
    this.#log("box.home", { op, step: "started" });
    const done = work(abort.signal)
      .then(
        (state) => {
          this.#state = state;
          this.#log("box.home", { op, step: "done", bytes: "size" in state ? state.size : 0, ms: this.#now() - started });
        },
        (error: unknown) => {
          const failure = abort.signal.aborted ? "stopped" : codeOf(error);
          const detail = failure === "refused" ? detailOf(error) : undefined;
          this.#state = { state: "failed", op, code: failure, ...(detail === undefined ? {} : { detail }) };
          this.#log("box.home", { op, step: "failed", code: failure, why: whyOf(error), ms: this.#now() - started });
        },
      )
      .finally(() => {
        ended();
        this.#job = undefined;
      });
    this.#job = { abort, done };
  }

  #progress(state: "backing_up" | "restoring", bytes: number): void {
    if (this.#state.state === state) {
      this.#state = { state, bytes };
    }
  }

  /** Rule 174's steps: the upload begun, the archive sealed into parts, the upload ended; any failure drops the upload. */
  async #backup(sealing: HomeSealing, token: string, signal: AbortSignal): Promise<Status> {
    const upload = await this.#beginUpload(token, signal);
    try {
      const parts = new Parts(
        this.#cap,
        (n, bytes) => this.#putPart(upload, n, bytes, token, signal),
        (sent) => this.#progress("backing_up", sent),
      );
      await parts.add(sealing.header);
      const stretch = new Stretch(HOME_SEGMENT_BYTES);
      await this.#sealArchive(signal, async (chunk) => {
        for (const full of stretch.take(chunk)) {
          await parts.add(sealing.seal(full));
        }
      });
      await parts.add(sealing.finish(stretch.rest()));
      await parts.flush();
      const size = await this.#endUpload(upload, parts.ended, token, signal);
      if (size !== parts.sent) {
        throw new HomeFailed("store");
      }
      return { state: "backed_up", backup: encodeBase64url(sealing.backup), size, header: sealing.header.length };
    } catch (error) {
      await this.#dropUpload(upload, token);
      throw error;
    }
  }

  /** The home's archive through zstd, each compressed chunk to `take` in order; ends once tar ended well. */
  async #sealArchive(signal: AbortSignal, take: (chunk: Uint8Array) => Promise<void>): Promise<void> {
    const packing = this.#archiver.pack(this.#folder, await this.#keptNames(), LEFT_OUT_BELOW);
    const zstd = createZstdCompress();
    const piping = pipeline(packing.output, zstd);
    piping.catch(() => undefined);
    packing.ended.catch(() => undefined);
    const stop = (): void => {
      packing.kill();
      zstd.destroy();
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      for await (const chunk of zstd as AsyncIterable<Uint8Array>) {
        await take(chunk);
      }
      await piping;
      await packing.ended;
    } catch (error) {
      stop();
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** The names at the top of the home that a backup holds: all but the left-out ones and the restore's own folders (rule 171). */
  async #keptNames(): Promise<Buffer[]> {
    const names = await readdir(this.#folder, { encoding: "buffer" });
    return names.filter((name) => !keptApart(name.toString("utf8")));
  }

  /** Rule 176's steps 1 to 4: the backup read through the opener into a folder of the restore's own, swapped in only once it is whole. */
  async #restore(opening: HomeOpening, token: string, signal: AbortSignal): Promise<Status> {
    // A sign-in made in this start before the restore is newer than any backup: it stays (rule 178).
    await this.#signins.look();
    const changed = this.#signins.changed();
    const staging = await this.#newFolder();
    const unpacking = this.#archiver.unpack(staging, EXTRACT_LEFT_OUT);
    const zstd = createZstdDecompress();
    const piping = pipeline(zstd, unpacking.input);
    piping.catch(() => undefined);
    unpacking.ended.catch(() => undefined);
    const stop = (): void => {
      unpacking.kill();
      zstd.destroy();
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const response = await this.#ask("GET", "/restore", token, signal, undefined, READ_MS);
      if (response.status !== 200 || response.body === null) {
        await response.body?.cancel().catch(() => undefined);
        throw new HomeFailed("store");
      }
      const reader = response.body.getReader();
      let read = 0;
      for (;;) {
        const next = await reader.read().catch((error: unknown) => {
          throw new HomeFailed(signal.aborted ? "stopped" : "store", { cause: error });
        });
        if (next.done) {
          break;
        }
        read += next.value.length;
        this.#progress("restoring", read);
        const data = opening.push(next.value);
        if (data.length > 0 && !zstd.write(data)) {
          await once(zstd, "drain", { signal });
        }
      }
      opening.finish();
      zstd.end();
      await piping;
      await unpacking.ended;
      await this.#swap(staging, changed).catch((error: unknown) => {
        throw new HomeFailed("swap", { cause: error });
      });
      return { state: "restored", backup: encodeBase64url(opening.backup), size: read };
    } catch (error) {
      stop();
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** A new folder of the restore's own at the top of the home, `.sylo-home-<n>`, which only the box's user reads. */
  async #newFolder(): Promise<string> {
    for (;;) {
      const folder = join(this.#folder, `${HOME_STAGING_PREFIX}${this.#folders++}`);
      try {
        await mkdir(folder, { mode: 0o700 });
        return folder;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
    }
  }

  /**
   * Rule 176's step 3: each name of the backup takes its place at the top of the home, every other kept name is moved aside, the left-out
   * paths below the top and the sign-in files that changed in this start are put back as the home had them, and what was moved aside goes.
   */
  async #swap(staging: string, changed: ReadonlySet<string>): Promise<void> {
    const home = this.#folder;
    const signins = await signinFiles(home, changed);
    const aside = `${staging}-aside`;
    await mkdir(aside, { mode: 0o700 });
    this.#signins.hold();
    let whole = false;
    try {
      await merge(home, staging, aside, "");
      for (const path of LEFT_OUT_BELOW) {
        if ((await exists(join(aside, path))) && !(await exists(join(home, path)))) {
          await mkdir(dirname(join(home, path)), { recursive: true });
          await rename(join(aside, path), join(home, path));
        }
      }
      for (const [path, kept] of signins) {
        await putBack(join(home, path), kept);
      }
      whole = true;
      // Only a whole swap removes what it moved aside: one that failed half way leaves the home's old entries there, a name no backup holds.
      await rm(aside, { recursive: true, force: true }).catch(() => undefined);
    } catch (error) {
      // A sign-in made in this start may have been moved aside with the rest, which the next broker removes: it goes back where it was, as
      // far as it can, and stays one to keep at the next try (each vendor's refresh token works once).
      for (const [path, kept] of signins) {
        await putBack(join(home, path), kept).catch(() => undefined);
      }
      throw error;
    } finally {
      await this.#signins.release(whole);
    }
  }

  async #beginUpload(token: string, signal: AbortSignal): Promise<string> {
    const answer = await this.#json(await this.#ask("POST", "/backup", token, signal), 200);
    const upload = answer.upload;
    if (typeof upload !== "string" || upload === "") {
      throw new HomeFailed("store");
    }
    return upload;
  }

  async #putPart(upload: string, n: number, bytes: Uint8Array, token: string, signal: AbortSignal): Promise<string> {
    const answer = await this.#json(await this.#ask("PUT", `/backup/${encodeURIComponent(upload)}/${n}`, token, signal, bytes), 200);
    if (typeof answer.etag !== "string" || answer.etag === "") {
      throw new HomeFailed("store");
    }
    return answer.etag;
  }

  async #endUpload(upload: string, parts: readonly { n: number; etag: string }[], token: string, signal: AbortSignal): Promise<number> {
    const body = JSON.stringify({ parts });
    const answer = await this.#json(await this.#ask("POST", `/backup/${encodeURIComponent(upload)}/end`, token, signal, body), 200);
    if (typeof answer.size !== "number" || !Number.isSafeInteger(answer.size)) {
      throw new HomeFailed("store");
    }
    return answer.size;
  }

  /** Drops an upload that won't end, as far as the route answers in a few seconds: an upload left begun lapses at the store on its own. */
  async #dropUpload(upload: string, token: string): Promise<void> {
    const signal = AbortSignal.timeout(DROP_MS);
    const response = await this.#ask("DELETE", `/backup/${encodeURIComponent(upload)}`, token, signal, undefined, DROP_MS).catch(() => undefined);
    await response?.body?.cancel().catch(() => undefined);
  }

  async #ask(method: string, path: string, token: string, signal: AbortSignal, body?: Uint8Array | string, ms = REQUEST_MS): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (typeof body === "string") {
      headers["content-type"] = "application/json";
    }
    try {
      return await this.#fetch(`${this.#route}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]),
      });
    } catch (error) {
      throw new HomeFailed(signal.aborted ? "stopped" : "store", { cause: error });
    }
  }

  /** A route's answer of `status` read as a JSON object; a part past the cap is the cap's (rule 173), any other answer the store's. */
  async #json(response: Response, status: number): Promise<Record<string, unknown>> {
    if (response.status !== status) {
      await response.body?.cancel().catch(() => undefined);
      throw new HomeFailed(response.status === 413 ? "too_large" : "store");
    }
    try {
      const parsed: unknown = JSON.parse(await response.text());
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Read as no answer below.
    }
    throw new HomeFailed("store");
  }
}

/** Whether a name at the top of the home is one no backup holds and no restore touches (rule 171). */
function keptApart(name: string): boolean {
  return LEFT_OUT_TOP.has(name) || name.startsWith(HOME_STAGING_PREFIX);
}

function under(folder: string | Buffer, name: Buffer): Buffer {
  return Buffer.concat([Buffer.from(folder), Buffer.from("/"), name]);
}

/** Whether a path from the home is one no backup holds and no restore touches (rule 171): a left-out path, or the restore's own folders. */
function leftOut(path: string): boolean {
  return HOME_LEFT_OUT.includes(path) || (!path.includes("/") && path.startsWith(HOME_STAGING_PREFIX));
}

/**
 * Moves each of `from`'s names into `into` (`path` is `into`'s place from the home), the entry of that name there moved aside first, then
 * every other name there aside but the left-out ones. A folder there that can't be moved (one of the image's own, which the container's
 * overlay won't rename, or one the image made as root) takes the backup's names one by one instead, as far as the user may write in it; an
 * entry there that can neither be moved nor replaced stays as it is.
 */
async function merge(into: string | Buffer, from: string | Buffer, aside: string | Buffer, path: string): Promise<void> {
  const staged = await readdir(from, { encoding: "buffer" });
  for (const name of staged.filter((each) => !leftOut(pathOf(path, each)))) {
    if (await movedAside(under(into, name), under(aside, name))) {
      await moved(under(from, name), under(into, name));
    } else if ((await isFolder(under(into, name))) && (await isFolder(under(from, name)))) {
      await mkdir(under(aside, name), { mode: 0o700 });
      await merge(under(into, name), under(from, name), under(aside, name), pathOf(path, name));
    }
  }
  const named = new Set(staged.map((name) => name.toString("latin1")));
  for (const name of await readdir(into, { encoding: "buffer" })) {
    if (!named.has(name.toString("latin1")) && !leftOut(pathOf(path, name))) {
      await movedAside(under(into, name), under(aside, name));
    }
  }
}

function pathOf(path: string, name: Buffer): string {
  return path === "" ? name.toString("utf8") : `${path}/${name.toString("utf8")}`;
}

/** Moves an entry aside: true, or when there is none; false when the box's user isn't allowed to move it. Any other failure stands. */
function movedAside(place: Buffer, aside: Buffer): Promise<boolean> {
  return rename(place, aside).then(
    () => true,
    (error: unknown) => errnoOf(error) === "ENOENT" || notAllowed(error),
  );
}

/** Moves the backup's entry into its place: false, and it stays in the restore's folder, where the box's user isn't allowed to write. */
function moved(staged: Buffer, place: Buffer): Promise<boolean> {
  return rename(staged, place).then(
    () => true,
    (error: unknown) => notAllowed(error),
  );
}

// A move the box's user isn't allowed, or that the container's filesystem won't make (an overlay renames no folder of the image's own:
// EXDEV): false, so the swap merges into the entry or leaves it as it is; any other failure stands.
function notAllowed(error: unknown): false {
  const errno = errnoOf(error);
  if (errno === "EACCES" || errno === "EPERM" || errno === "EBUSY" || errno === "EXDEV") {
    return false;
  }
  throw error;
}

function errnoOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function isFolder(path: Buffer): Promise<boolean> {
  return lstat(path).then(
    (stat) => stat.isDirectory(),
    () => false,
  );
}

function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Whose failure it was (rule 177): the backup's only when the core refused it or tar or zstd refused its bytes, as each would at every try;
 * anything else, a full disk, a filesystem's error, a killed or failed process, is the box's own, as are failures this code can't place.
 */
function codeOf(error: unknown): HomeFailure {
  if (error instanceof HomeFailed) {
    return error.code;
  }
  if (error instanceof CoreRefused) {
    return "refused";
  }
  if (error instanceof ArchiveFailed) {
    return error.fault;
  }
  const errno = errnoOf(error);
  if (errno?.startsWith("ZSTD_error_") === true) {
    return errno === "ZSTD_error_memory_allocation" ? "killed" : "archive";
  }
  return errno === undefined ? "killed" : "disk";
}

/** What failed, content-free for the log: an errno code, the core's code, an archiver's exit, or our own words for it. */
function whyOf(error: unknown): string {
  if (error instanceof CoreRefused) {
    return error.code;
  }
  const found = errnoOf(error) ?? (error instanceof Error ? messageOf(error) : "");
  return /^[A-Za-z0-9_ :.-]{1,40}$/.test(found) ? found : "other";
}

/** An error's cause's reason when it has one, else its own message, which `whyOf` keeps only when it holds no path or quote. */
function messageOf(error: Error): string {
  return error.cause instanceof Error ? whyOf(error.cause) : error.message;
}

function detailOf(error: unknown): string | undefined {
  return error instanceof CoreRefused && DETAIL.test(error.code) ? error.code : undefined;
}

/** A sign-in file as the home holds it before a swap: its bytes and mode, or none when it was removed (rule 178). */
type SigninKept = { readonly bytes: Buffer; readonly mode: number } | undefined;

async function signinFiles(home: string, changed: ReadonlySet<string>): Promise<Map<string, SigninKept>> {
  const kept = new Map<string, SigninKept>();
  for (const path of changed) {
    const place = join(home, path);
    const stat = await lstat(place).catch(() => undefined);
    kept.set(path, stat?.isFile() === true ? { bytes: await readFile(place), mode: stat.mode & 0o777 } : undefined);
  }
  return kept;
}

/**
 * Writes a sign-in file back whole, moved over its place, or removes the backup's when the home had none. It follows no link the backup laid
 * down: the part is made new, never written through an entry of its name, and a folder of the file's that is a link takes no file, so the
 * backup's stays.
 */
async function putBack(place: string, kept: SigninKept): Promise<void> {
  if (kept === undefined) {
    await rm(place, { force: true });
    return;
  }
  const folder = await lstat(dirname(place)).catch(() => undefined);
  if (folder === undefined) {
    await mkdir(dirname(place), { recursive: true });
  } else if (!folder.isDirectory()) {
    return;
  }
  const part = `${place}${HOME_STAGING_PREFIX}put`;
  await rm(part, { force: true });
  await writeFile(part, kept.bytes, { mode: kept.mode, flag: "wx" });
  await rename(part, place);
}

/** The archive's compressed stream cut into stretches of the segment's size, each sealed as it fills; the rest is the last's (rule 171). */
class Stretch {
  readonly #bytes: Uint8Array;
  #fill = 0;

  constructor(size: number) {
    this.#bytes = new Uint8Array(size);
  }

  /** The stretches `chunk` fills, each a copy, in order; what is left waits for the next chunk. */
  take(chunk: Uint8Array): Uint8Array[] {
    const full: Uint8Array[] = [];
    let at = 0;
    while (at < chunk.length) {
      const taken = Math.min(chunk.length - at, this.#bytes.length - this.#fill);
      this.#bytes.set(chunk.subarray(at, at + taken), this.#fill);
      this.#fill += taken;
      at += taken;
      if (this.#fill === this.#bytes.length) {
        full.push(this.#bytes.slice());
        this.#fill = 0;
      }
    }
    return full;
  }

  rest(): Uint8Array {
    return this.#bytes.slice(0, this.#fill);
  }
}

/** A backup's bytes in parts of `HOME_PART_BYTES`, each sent once full, the last with the rest; one part held at a time (rule 174). */
class Parts {
  readonly #part = new Uint8Array(HOME_PART_BYTES);
  readonly #cap: number;
  readonly #send: (n: number, bytes: Uint8Array) => Promise<string>;
  readonly #progress: (sent: number) => void;
  readonly #ended: { n: number; etag: string }[] = [];
  #fill = 0;
  #sent = 0;

  constructor(cap: number, send: (n: number, bytes: Uint8Array) => Promise<string>, progress: (sent: number) => void) {
    this.#cap = cap;
    this.#send = send;
    this.#progress = progress;
  }

  /** The bytes sent so far. */
  get sent(): number {
    return this.#sent;
  }

  /** Every part sent, with the tag the route gave it, for the upload's end. */
  get ended(): readonly { n: number; etag: string }[] {
    return this.#ended;
  }

  /** Adds a backup's bytes; past the cap the backup ends `too_large`, before anything past it is sent (rule 179). */
  async add(bytes: Uint8Array): Promise<void> {
    if (this.#sent + this.#fill + bytes.length > this.#cap) {
      throw new HomeFailed("too_large");
    }
    let at = 0;
    while (at < bytes.length) {
      const taken = Math.min(bytes.length - at, this.#part.length - this.#fill);
      this.#part.set(bytes.subarray(at, at + taken), this.#fill);
      this.#fill += taken;
      at += taken;
      if (this.#fill === this.#part.length) {
        await this.#sendPart();
      }
    }
  }

  /** Sends what is left as the last part, when anything is. */
  async flush(): Promise<void> {
    if (this.#fill > 0) {
      await this.#sendPart();
    }
  }

  async #sendPart(): Promise<void> {
    const n = this.#ended.length + 1;
    const etag = await this.#send(n, this.#part.subarray(0, this.#fill));
    this.#ended.push({ n, etag });
    this.#sent += this.#fill;
    this.#fill = 0;
    this.#progress(this.#sent);
  }
}

/**
 * The coding programs' sign-in files, looked at every few seconds (rule 178): each look that finds one made, removed, or of another size or
 * modification time counts once, and the files it found changed are remembered for a restore. A restore's swap is no change.
 */
class SigninWatch {
  readonly #home: string;
  readonly #every: number;
  #seen = new Map<string, string>();
  readonly #changed = new Set<string>();
  #count = 0;
  #held: boolean = false;
  #started: boolean = false;
  #timer: ReturnType<typeof setInterval> | undefined;
  #looking: Promise<void> | undefined;

  constructor(home: string, every: number) {
    this.#home = home;
    this.#every = every;
  }

  get count(): number {
    return this.#count;
  }

  async start(): Promise<void> {
    this.#seen = await this.#read();
    this.#started = true;
    this.#timer = setInterval(() => void this.look(), this.#every);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  /** The files changed since the start or the last swap. */
  changed(): ReadonlySet<string> {
    return new Set(this.#changed);
  }

  look(): Promise<void> {
    this.#looking ??= this.#lookOnce().finally(() => {
      this.#looking = undefined;
    });
    return this.#looking;
  }

  /** A swap is under way: no look counts until it ends. */
  hold(): void {
    this.#held = true;
  }

  /** The swap ended: what the files are now is where the next look starts from; the changed ones stay to keep when it wasn't whole. */
  async release(whole: boolean): Promise<void> {
    await this.#looking;
    this.#seen = await this.#read();
    if (whole) {
      this.#changed.clear();
    }
    this.#held = false;
  }

  async #lookOnce(): Promise<void> {
    if (this.#held || !this.#started) {
      return;
    }
    const now = await this.#read();
    if (this.#held) {
      return;
    }
    let changed = false;
    for (const [path, seen] of now) {
      if (this.#seen.get(path) !== seen) {
        changed = true;
        this.#changed.add(path);
      }
    }
    this.#seen = now;
    if (changed) {
      this.#count += 1;
    }
  }

  async #read(): Promise<Map<string, string>> {
    const read = new Map<string, string>();
    for (const path of HOME_SIGNIN_FILES) {
      const stat = await lstat(join(this.#home, path)).catch(() => undefined);
      read.set(path, stat === undefined ? "absent" : `${stat.size}:${stat.mtimeMs}`);
    }
    return read;
  }
}
