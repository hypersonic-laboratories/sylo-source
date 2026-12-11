// The person's logins as one archive (the browser-box spec, rules 44 to 47): Chrome's cookies, session cookies included, read through the
// DevTools protocol so a save leaves the page as it is, and its site storage (Local Storage and IndexedDB) from the profile. Saving packs a
// snapshot the box keeps for its parts; loading takes an archive in parts, then replaces the logins and starts Chrome with them (again, if it ran).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ARCHIVE_PART_BYTES, MAX_ARCHIVE_BYTES } from "@sylo/protocol/box/ops";
import { failed, refused } from "./calls.ts";
import type { Cdp } from "./cdp.ts";

/** The format token this box writes and reads: a gzipped tar of `cookies.json` and the profile's site storage. */
export const LOGINS_FORMAT = "chrome-logins-1";
const COOKIES = "cookies.json";
const LOCAL_STORAGE = "Default/Local Storage";
const INDEXED_DB = "Default/IndexedDB";
/** What a load clears from the profile before it unpacks, so the logins are the archive's alone and no old tab comes back. */
const CLEARED = [LOCAL_STORAGE, INDEXED_DB, "Default/Session Storage", "Default/Sessions", "Default/Cookies", "Default/Cookies-journal"];
/** How long after a page changes its site storage Chrome has written it out: its 5-second commit delay, and a second to spare. */
export const STORAGE_WRITE_MS = 6000;
/** A snapshot is kept this long after the connection that asked for it ends (rule 3). */
export const SNAPSHOT_KEPT_MS = 10 * 60_000;

interface Snapshot {
  readonly id: string;
  readonly bytes: Buffer;
  readonly parts: number;
  readonly connection: number;
  timer?: ReturnType<typeof setTimeout>;
}

interface Loading {
  readonly parts: number;
  readonly size: number;
  readonly format: string;
  readonly chunks: Buffer[];
}

export interface LoginsOptions {
  /** Chrome's profile folder. */
  readonly profile: string;
}

/** A cookie as `Storage.getCookies` gives it; `Storage.setCookies` takes it back without what Chrome computes itself. */
type Cookie = Record<string, unknown>;

export class Logins {
  readonly #profile: string;
  #snapshot: Snapshot | undefined;
  #loading: Loading | undefined;
  /** Whether logins were loaded in this start (rule 56). */
  loaded = false;
  /** The logins as last saved or put in Chrome in this start, for a Chrome started again after it went away by itself (rule 120). */
  #kept: Archive | undefined;

  constructor(options: LoginsOptions) {
    this.#profile = options.profile;
  }

  /**
   * `logins_save` (rule 45): a new snapshot of the logins as they are, replacing the one kept. Chrome writes a page's site storage to disk
   * about 5 seconds after the page changes it, so the save waits until that long has passed since a page last acted or loaded.
   */
  async save(cdp: Cdp, connection: number, lastActivity: number): Promise<string> {
    this.#drop();
    await delay(Math.max(0, lastActivity + STORAGE_WRITE_MS - Date.now()));
    const { cookies } = await cdp.send<{ cookies: Cookie[] }>("Storage.getCookies", {}, { timeoutMs: 10_000 });
    const bytes = await this.#pack(cookies);
    const snapshot: Snapshot = { id: randomBytes(16).toString("base64url"), bytes, parts: Math.ceil(bytes.length / ARCHIVE_PART_BYTES), connection };
    this.#snapshot = snapshot;
    this.#kept = { bytes, cookies };
    return JSON.stringify({ snapshot: snapshot.id, size: bytes.length, parts: snapshot.parts, format: LOGINS_FORMAT });
  }

  /** `logins_part` (rule 46): the snapshot's part in base64url. */
  part(snapshotId: string, part: number): string {
    const snapshot = this.#snapshot;
    if (snapshot === undefined || snapshot.id !== snapshotId || part > snapshot.parts) {
      throw refused("not_found");
    }
    return snapshot.bytes.subarray((part - 1) * ARCHIVE_PART_BYTES, part * ARCHIVE_PART_BYTES).toString("base64url");
  }

  /** The connection that asked for the snapshot ended: it's kept 10 minutes more (rule 3). */
  connectionEnded(connection: number): void {
    const snapshot = this.#snapshot;
    if (snapshot !== undefined && snapshot.connection === connection && snapshot.timer === undefined) {
      snapshot.timer = setTimeout(() => this.#drop(), SNAPSHOT_KEPT_MS);
      snapshot.timer.unref();
    }
  }

  /** The logins as last saved or put in Chrome in this start, if any were. */
  get kept(): Archive | undefined {
    return this.#kept;
  }

  /** The box stops: nothing is kept. */
  forget(): void {
    this.#drop();
    this.#loading = undefined;
    this.#kept = undefined;
  }

  #drop(): void {
    clearTimeout(this.#snapshot?.timer);
    this.#snapshot = undefined;
  }

  /**
   * One part of `logins_load` (rule 47). A part before the last answers its place; the last returns the archive whole, read and checked, for
   * the caller to put in place. Part 1 starts a load and drops any unfinished one; a later part out of order leaves the load as it was.
   */
  async take(args: { part: number; parts: number; size: number; format: string; data: string }): Promise<{ answer: string } | { archive: Archive }> {
    if (args.part === 1) {
      this.#loading = { parts: args.parts, size: args.size, format: args.format, chunks: [] };
    }
    const loading = this.#loading;
    if (
      loading === undefined ||
      args.part !== loading.chunks.length + 1 ||
      args.parts !== loading.parts ||
      args.size !== loading.size ||
      args.format !== loading.format
    ) {
      throw refused("out_of_order");
    }
    loading.chunks.push(Buffer.from(args.data, "base64url"));
    if (args.part < args.parts) {
      return { answer: JSON.stringify({ part: args.part, parts: args.parts }) };
    }
    this.#loading = undefined;
    if (args.format !== LOGINS_FORMAT) {
      throw refused("bad_archive", "format");
    }
    return { archive: await readArchive(Buffer.concat(loading.chunks)) };
  }

  /** Replaces the profile's logins with the archive's: Chrome must be stopped. Its cookies go back once Chrome runs again (`restoreCookies`). */
  async unpack(archive: Archive): Promise<void> {
    await Promise.all(CLEARED.map((part) => rm(join(this.#profile, part), { recursive: true, force: true })));
    await run("tar", ["-xz", "-C", this.#profile, "--no-same-owner", "--no-same-permissions", `--exclude=${COOKIES}`, "-f", "-"], archive.bytes);
    this.loaded = true;
  }

  /** Takes an archive's logins out of the profile again, as a load that was undone, and keeps none for a Chrome that goes away: Chrome must be stopped. */
  async clear(): Promise<void> {
    this.#kept = undefined;
    await Promise.all(CLEARED.map((part) => rm(join(this.#profile, part), { recursive: true, force: true })));
    this.loaded = false;
  }

  async restoreCookies(cdp: Cdp, archive: Archive): Promise<void> {
    await cdp.send("Storage.clearCookies", {});
    if (archive.cookies.length > 0) {
      await cdp.send("Storage.setCookies", { cookies: archive.cookies.map(cookieParam) }, { timeoutMs: 15_000 });
    }
    // Kept once the cookies are in, the load's last step: a load given up before it (a Chrome that would not take them) keeps nothing.
    this.#kept = archive;
  }

  async #pack(cookies: readonly Cookie[]): Promise<Buffer> {
    const dir = await mkdtemp(join(tmpdir(), "sylo-logins-"));
    try {
      await writeFile(join(dir, COOKIES), JSON.stringify(cookies), { mode: 0o600 });
      const storage = await this.#present([LOCAL_STORAGE, INDEXED_DB]);
      let bytes = await this.#tar(dir, storage);
      // IndexedDB can be far larger than a login needs: without it, the cookies and Local Storage may still fit.
      if (bytes.length > MAX_ARCHIVE_BYTES && storage.includes(INDEXED_DB)) {
        bytes = await this.#tar(
          dir,
          storage.filter((part) => part !== INDEXED_DB),
        );
      }
      if (bytes.length > MAX_ARCHIVE_BYTES) {
        throw failed("too_large");
      }
      return bytes;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async #present(parts: readonly string[]): Promise<string[]> {
    const found = await Promise.all(parts.map(async (part) => ((await stat(join(this.#profile, part)).catch(() => undefined)) === undefined ? [] : [part])));
    return found.flat();
  }

  // Site storage is read while Chrome runs, so a file can change as it's read: tar says so with exit 1 and keeps what it read.
  async #tar(dir: string, storage: readonly string[]): Promise<Buffer> {
    const out = join(dir, "logins.tgz");
    await run("tar", ["-cz", "-f", out, "--warning=no-file-changed", "-C", dir, COOKIES, "-C", this.#profile, ...storage], undefined, [0, 1]);
    const bytes = await readFile(out);
    await rm(out, { force: true });
    return bytes;
  }
}

/** An archive that read as this box's format: its bytes and its cookies. */
export interface Archive {
  readonly bytes: Buffer;
  readonly cookies: readonly Cookie[];
}

const ALLOWED = [COOKIES, `${LOCAL_STORAGE}/`, `${INDEXED_DB}/`, LOCAL_STORAGE, INDEXED_DB];

// Reads an archive as `chrome-logins-1`, or refuses it with `bad_archive`: only plain files and folders under the parts it holds, no path that
// climbs out, and cookies that are a list of objects.
export async function readArchive(bytes: Buffer): Promise<Archive> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throw refused("bad_archive");
  }
  const listing = await run("tar", ["-tvz", "-f", "-"], bytes).catch(() => {
    throw refused("bad_archive");
  });
  const names = await run("tar", ["-tz", "-f", "-"], bytes).catch(() => {
    throw refused("bad_archive");
  });
  const types = listing
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => line[0]);
  const paths = names.toString("utf8").split("\n").filter(Boolean);
  const fits = (path: string): boolean =>
    !path.startsWith("/") && !path.split("/").includes("..") && ALLOWED.some((allowed) => path === allowed || path.startsWith(allowed));
  if (types.length !== paths.length || !types.every((type) => type === "-" || type === "d") || !paths.every(fits) || !paths.includes(COOKIES)) {
    throw refused("bad_archive");
  }
  const cookies = await run("tar", ["-xzO", "-f", "-", COOKIES], bytes).catch(() => {
    throw refused("bad_archive");
  });
  const parsed = parseJson(cookies.toString("utf8"));
  if (!Array.isArray(parsed) || !parsed.every((cookie) => typeof cookie === "object" && cookie !== null && !Array.isArray(cookie))) {
    throw refused("bad_archive");
  }
  return { bytes, cookies: parsed as Cookie[] };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// What `Storage.setCookies` takes of a cookie `Storage.getCookies` gave: all but what Chrome computes; a session cookie has no expiry.
function cookieParam(cookie: Cookie): Cookie {
  const { size: _size, session, expires, partitionKeyOpaque: _opaque, ...rest } = cookie;
  return session === true || typeof expires !== "number" || expires < 0 ? rest : { ...rest, expires };
}

/** Runs a command with no shell, feeding it `input`; its output, or a rejection for an exit code not in `ok`. */
function run(command: string, args: readonly string[], input?: Buffer, ok: readonly number[] = [0]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => (ok.includes(code ?? -1) ? resolve(Buffer.concat(chunks)) : reject(new Error(`${command} exited ${code}`))));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}
