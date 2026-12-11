// A Hub tool app's own files as a call sees them (`sylo.files`; the apps spec, rules 17 and 18). One `FilesCall` is made for one tool call of one app and is bound to that
// app's id here, by the desk that loaded the isolate: nothing the app sends names an app, a person, a folder or a record, so there is nothing to forge. The files are
// rows of the person's Files (`FilesDesk.filesForApp`), kept under a work key of the app's own that only that desk builds, sealed under `files` like the person's, and
// counted in the person's Drive as the app's. A put is visible to the call that made it; the host keeps it when the tool call has answered and the app still stands as
// the call began, and deletes it when the call throws, times out, is stopped, or the app was removed, held, withdrawn or updated meanwhile. A removal is applied at once.
//
// Everything an app sends is a stranger's data and is checked here before anything else. A refusal the app can answer is a `SyloError` whose message is exactly one
// code; any other refusal ends the call as `AppFailed` does. A name, a type, an id and the bytes are never logged, nor any error text.
import { fileNameOf, MAX_FILE_BYTES } from "@sylo/protocol/client/files";
import { appError, refusalOf, type StorageRefusal } from "../files/storage-refusal.ts";
import type { Log } from "../log.ts";
import { AppFailed, type AppFileInfo, type AppGivenFile, type FilesApi, MAX_FILE_LIST, MAX_FILE_PUTS, MAX_FILE_READ_BYTES, SyloError } from "./sandbox.ts";

/** A file as the store lists it: nothing the person's own files carry beyond what the app is told. */
export interface StoredFile {
  readonly id: string;
  readonly name: string;
  readonly media: string;
  readonly size: number;
  readonly at: number;
}

export type StoredPut = { readonly ok: true; readonly file: StoredFile } | { readonly ok: false; readonly refusal: StorageRefusal };
export type StoredRead =
  | { readonly ok: true; readonly file: StoredFile; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly why: "not_found" | "too_large" | "unavailable" };

/**
 * One app's files in the person's Files, as the desk needs them. Built by `FilesDesk.filesForApp(app)` for the id the desk loaded, so no method takes an app. A
 * file of any other work, the person's own included, is `not_found` to every method, by the same lookup as an id nothing has.
 */
export interface AppFilesStore {
  put(bytes: Uint8Array, name: string, media: string): Promise<StoredPut>;
  /** The file with this id and its bytes if it is one of the app's and has at most `room` bytes; else why not. One lookup of the id, whatever the id is. */
  read(id: string, room: number): Promise<StoredRead>;
  /** The app's files, newest first, at most `limit`. */
  list(limit: number): Promise<{ readonly ok: true; readonly files: StoredFile[] } | { readonly ok: false }>;
  remove(id: string): Promise<"removed" | "not_found" | "unavailable">;
  /** Hands every file of the app to the person, where it is, and answers how many moved: no bytes are copied, so it needs no room. */
  keep(): Promise<number>;
  /** Deletes every file of the app; `left` are those that could not be deleted now (no key, the backend out of reach), for a later pass. */
  wipe(): Promise<{ readonly gone: number; readonly left: number }>;
}

export interface FilesHost {
  /** The app's files, or none where this Sylo keeps no Files: every call is then `unavailable`. */
  readonly store: (app: string) => AppFilesStore | undefined;
  /** The apps that own files now. */
  readonly owners: () => string[];
  readonly now: () => number;
  readonly log: Log;
  /** Takes one of the app's puts for the day; gives back the ones a call did not keep. */
  readonly take: (app: string) => boolean;
  readonly give: (app: string, count: number) => void;
}

/** How a call ended: nothing put, kept, or deleted because the app no longer stands as the call began. */
export type FilesCommit = "nothing" | "committed" | "gone";

/** A file handed to a call by a flag that says `file: true`: kept in memory for the call alone. */
export interface Given {
  readonly info: AppFileInfo;
  readonly bytes: Uint8Array;
}

const DAY_SECONDS = 86_400;

/** The media types an app's own word is taken for, when the bytes are text: plain kinds only, never one a browser would run or draw. */
const TEXT_KINDS: readonly string[] = ["text/plain", "text/markdown", "text/csv", "text/tab-separated-values", "application/json"] as const;

const MARKUP = /<\s*(?:svg|html|script|iframe|object|embed|!doctype|\?xml)/iu;

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0): boolean {
  return bytes.length >= at + prefix.length && prefix.every((byte, index) => bytes[at + index] === byte);
}

/** The text of `bytes` if they are UTF-8 with no control characters but a line break or a tab, else undefined. */
function textOf(bytes: Uint8Array): string | undefined {
  try {
    // The head only, in stream mode: a character the head cuts in the middle is not a fault.
    // biome-ignore lint/style/useNamingConvention: the platform's own option name.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, 4096), { stream: true });
    return /[\p{Cc}]/u.test(text.replace(/[\n\r\t]/gu, "")) ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * The media type a file is kept as: found from its bytes, never from the app's word, except for a plain text kind it names for bytes that are text. What a browser
 * would run or draw (HTML, SVG, XML, a script, anything that holds such markup) is kept as `application/octet-stream`, so the Drive offers it only as a download.
 */
export function mediaOf(bytes: Uint8Array, hint: string | undefined): string {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "application/pdf";
  }
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return "image/gif";
  }
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    return "application/zip";
  }
  const text = textOf(bytes);
  if (text === undefined) {
    return "application/octet-stream";
  }
  if (MARKUP.test(text)) {
    return "application/octet-stream";
  }
  const wanted = hint?.trim().toLowerCase().split(";")[0]?.trim();
  return wanted !== undefined && TEXT_KINDS.includes(wanted) ? wanted : "text/plain";
}

/** The app's files for the person's Sylo: the lock and the wipe, and a `FilesCall` for each tool call. */
export class AppFilesDesk {
  readonly #host: FilesHost;
  readonly #locked: <T>(app: string, task: () => Promise<T> | T) => Promise<T>;
  readonly #epochs = new Map<string, number>();

  /** `locked` is the app's lock, shared with its saved items, so a commit and a wipe never interleave. */
  constructor(host: FilesHost, locked: <T>(app: string, task: () => Promise<T> | T) => Promise<T>) {
    this.#host = host;
    this.#locked = locked;
  }

  locked<T>(app: string, task: () => Promise<T> | T): Promise<T> {
    return this.#locked(app, task);
  }

  /** How many times the app has been wiped: a call that began before a wipe keeps nothing after it. */
  epoch(app: string): number {
    return this.#epochs.get(app) ?? 0;
  }

  /** The apps that own files now. */
  apps(): string[] {
    return this.#host.owners();
  }

  /**
   * Deletes every file of `app`, under its lock, and ends the right of every call that began before it to keep anything. Removing an app, and a withdrawal, come
   * here, and a pass that finds files of an app the person no longer lists comes here again until none is left. Answers how many files went.
   */
  wipe(app: string): Promise<number> {
    this.#epochs.set(app, this.epoch(app) + 1);
    return this.locked(app, async () => {
      const store = this.#host.store(app);
      if (store === undefined) {
        return 0;
      }
      const { gone, left } = await store.wipe();
      if (gone > 0 || left > 0) {
        this.#host.log("hubapp.files", { app, outcome: "wiped", files: gone, left });
      }
      return gone;
    });
  }

  /**
   * Hands every file of `app` to the person (Save its files to Drive), under its lock, and ends the right of every call that began before it to keep anything, as a
   * wipe does, so a file put after this answers is the app's again and a put in flight commits nothing. Answers how many files moved.
   */
  keep(app: string): Promise<number> {
    this.#epochs.set(app, this.epoch(app) + 1);
    return this.locked(app, async () => {
      const store = this.#host.store(app);
      if (store === undefined) {
        return 0;
      }
      const moved = await store.keep();
      if (moved > 0) {
        this.#host.log("hubapp.files", { app, outcome: "kept", files: moved });
      }
      return moved;
    });
  }

  /** The files for one tool call of `app`. `stands` is whether the app still stands as the call began; `given` the files a flag handed it. */
  forCall(app: string, stands: () => boolean, given: ReadonlyMap<string, Given>): FilesCall {
    return new FilesCall(this, this.#host, app, stands, given);
  }
}

/** The app's files for one tool call. */
export class FilesCall implements FilesApi {
  readonly #desk: AppFilesDesk;
  readonly #host: FilesHost;
  readonly #app: string;
  readonly #stands: () => boolean;
  readonly #given: ReadonlyMap<string, Given>;
  readonly #epoch: number;
  readonly #kept = new Set<string>();
  // The budget of bytes read: what the call was handed counts at once, and what it reads of its own files as it reads them. Reads take turns, so it is exact.
  #bytesRead: number;
  #reading: Promise<unknown> = Promise.resolve();
  #puts = 0;
  #reads = 0;
  #removes = 0;
  #bytesIn = 0;
  #closed = false;

  constructor(desk: AppFilesDesk, host: FilesHost, app: string, stands: () => boolean, given: ReadonlyMap<string, Given>) {
    this.#desk = desk;
    this.#host = host;
    this.#app = app;
    this.#stands = stands;
    this.#given = given;
    this.#epoch = desk.epoch(app);
    this.#bytesRead = [...given.values()].reduce((sum, each) => sum + each.bytes.length, 0);
  }

  // Read through a method, so a check made again after an await sees that the call ended meanwhile.
  #over(): boolean {
    return this.#closed;
  }

  // The store is there and the app still stands as the call began; otherwise nothing is served and nothing is written.
  #store(): AppFilesStore {
    if (this.#over()) {
      throw new AppFailed("refused");
    }
    const store = this.#host.store(this.#app);
    if (store === undefined || !this.#stands() || this.#desk.epoch(this.#app) !== this.#epoch) {
      throw new SyloError("unavailable");
    }
    return store;
  }

  // What the app gives for a file: bytes it made, as an array or a buffer.
  #bytes(bytes: unknown): Uint8Array {
    if (bytes instanceof Uint8Array) {
      return bytes;
    }
    if (bytes instanceof ArrayBuffer) {
      return new Uint8Array(bytes);
    }
    throw new AppFailed("refused");
  }

  // The name and the type the app gave: the name must make a file name, the type is a hint and must be text if given. Anything else is a bug in the app.
  #options(options: unknown): { readonly name: string; readonly hint: string | undefined } {
    if (typeof options !== "object" || options === null) {
      throw new AppFailed("refused");
    }
    const { name, type } = options as { readonly name?: unknown; readonly type?: unknown };
    const named = typeof name === "string" ? fileNameOf(name) : undefined;
    if (named === undefined || (type !== undefined && typeof type !== "string")) {
      throw new AppFailed("refused");
    }
    return { name: named, hint: type };
  }

  #info(file: StoredFile): AppFileInfo {
    return { id: file.id, name: file.name, type: file.media, size: file.size, at: file.at };
  }

  async put(bytes: unknown, options?: unknown): Promise<string> {
    const data = this.#bytes(bytes);
    const { name, hint } = this.#options(options);
    const store = this.#store();
    if (data.length > MAX_FILE_BYTES) {
      throw appError(refusalOf("too_large", { limit: MAX_FILE_BYTES }));
    }
    // The call's puts are reserved before anything is awaited, so puts made together cannot all pass the last of the call's.
    if (this.#puts >= MAX_FILE_PUTS) {
      throw new SyloError("rate_limited");
    }
    this.#puts += 1;
    if (!this.#host.take(this.#app)) {
      this.#puts -= 1;
      throw new SyloError("rate_limited", this.#untilTomorrow());
    }
    let stored: StoredPut;
    try {
      stored = await store.put(data, name, mediaOf(data, hint));
    } catch (error) {
      this.#undo();
      throw error;
    }
    if (!stored.ok) {
      this.#undo();
      throw appError(stored.refusal);
    }
    // The call ended, or the app was removed, held, withdrawn or updated, while the file was being kept: nothing stays of it.
    if (this.#over() || !this.#stands() || this.#desk.epoch(this.#app) !== this.#epoch) {
      await store.remove(stored.file.id).catch(() => undefined);
      this.#undo();
      throw new SyloError("unavailable");
    }
    this.#kept.add(stored.file.id);
    this.#bytesIn += stored.file.size;
    return stored.file.id;
  }

  #undo(): void {
    this.#puts -= 1;
    this.#host.give(this.#app, 1);
  }

  // Seconds until the app's day begins again: it counts by UTC day.
  #untilTomorrow(): number {
    return DAY_SECONDS - (Math.floor(this.#host.now() / 1000) % DAY_SECONDS);
  }

  async read(id: unknown): Promise<AppFileInfo & { readonly bytes: Uint8Array }> {
    if (typeof id !== "string") {
      throw new AppFailed("refused");
    }
    const turn = this.#reading.then(() => this.#readOne(id));
    this.#reading = turn.catch(() => undefined);
    return turn;
  }

  async #readOne(id: string): Promise<AppFileInfo & { readonly bytes: Uint8Array }> {
    const store = this.#store();
    this.#reads += 1;
    // A file the call was handed is read from memory, and was counted when it was handed.
    const handed = this.#given.get(id);
    if (handed !== undefined) {
      return { ...handed.info, bytes: handed.bytes.slice() };
    }
    const found = await store.read(id, MAX_FILE_READ_BYTES - this.#bytesRead);
    this.#store();
    if (!found.ok) {
      throw new SyloError(found.why);
    }
    this.#bytesRead += found.bytes.length;
    return { ...this.#info(found.file), bytes: found.bytes };
  }

  async list(): Promise<AppFileInfo[]> {
    const store = this.#store();
    this.#reads += 1;
    const listed = await store.list(MAX_FILE_LIST);
    this.#store();
    if (!listed.ok) {
      throw new SyloError("unavailable");
    }
    return listed.files.map((file) => this.#info(file));
  }

  async remove(id: unknown): Promise<void> {
    if (typeof id !== "string") {
      throw new AppFailed("refused");
    }
    const store = this.#store();
    const done = await store.remove(id);
    if (done === "removed") {
      this.#removes += 1;
      this.#kept.delete(id);
      return;
    }
    throw new SyloError(done);
  }

  async given(): Promise<AppGivenFile[]> {
    this.#store();
    return [...this.#given.values()].map(({ info }) => ({ id: info.id, name: info.name, type: info.type, size: info.size }));
  }

  // Deletes every file this call put and still stands: given back to the app's day.
  async #dropKept(): Promise<void> {
    const store = this.#host.store(this.#app);
    const ids = [...this.#kept];
    this.#kept.clear();
    let dropped = 0;
    for (const id of ids) {
      if (store !== undefined && (await store.remove(id).catch(() => "unavailable")) !== "unavailable") {
        dropped += 1;
      }
    }
    this.#host.give(this.#app, ids.length);
    if (dropped < ids.length) {
      this.#host.log("hubapp.files", { app: this.#app, outcome: "left", files: ids.length - dropped });
    }
  }

  /** Deletes what the call put and gives back what it took of the app's day: the call ended without a commit. */
  async abandon(): Promise<void> {
    if (this.#over()) {
      return;
    }
    this.#closed = true;
    await this.#dropKept();
    if (this.#puts + this.#reads + this.#removes > 0) {
      this.#log("abandoned");
    }
  }

  /**
   * Keeps what the call put, once, under the app's lock, after the tool call answered. It deletes them instead when the app was removed, held, withdrawn or updated
   * since the call began.
   */
  async commit(): Promise<FilesCommit> {
    if (this.#over()) {
      return "nothing";
    }
    this.#closed = true;
    if (this.#kept.size === 0) {
      if (this.#reads + this.#removes > 0) {
        this.#log("nothing");
      }
      return "nothing";
    }
    const outcome = await this.#desk.locked(this.#app, async (): Promise<FilesCommit> => {
      if (this.#desk.epoch(this.#app) !== this.#epoch || !this.#stands()) {
        await this.#dropKept();
        return "gone";
      }
      return "committed";
    });
    this.#log(outcome);
    return outcome;
  }

  #log(outcome: FilesCommit | "abandoned"): void {
    this.#host.log("hubapp.files", {
      app: this.#app,
      puts: this.#puts,
      reads: this.#reads,
      removes: this.#removes,
      bytesIn: this.#bytesIn,
      bytesOut: this.#bytesRead,
      outcome,
    });
  }
}
