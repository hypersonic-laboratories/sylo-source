// The box's downloads (the browser-box spec, rules 136 to 141): Chrome saves every download of the person's profile into a folder of the
// box's own, named by Chrome's id for it, and tells the broker as it begins and as it comes. The box keeps one whole only when it is at most
// 10 MiB and of a type `downloadType` reads by its bytes and name, and deletes any other at once. Records live in memory alone; a kept
// download's bytes stay in the folder until `download_end` names it or the box stops.
import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type DownloadRecord, type DownloadRefusal, type DownloadType, downloadType } from "@sylo/protocol/box/downloads";
import { DOWNLOAD_PART_BYTES, MAX_DOWNLOAD_BYTES, MAX_LISTED_DOWNLOADS } from "@sylo/protocol/box/ops";
import { failed, refused } from "./calls.ts";
import type { Cdp, CdpEvent } from "./cdp.ts";
import { writtenName } from "./observation.ts";

/** Past `d9999` the box keeps no download (rule 136). */
const MAX_DOWNLOADS = 9999;
/** A download's file name is written as a name is, but cut to 120 code points (rule 138). */
const MAX_FILE = 120;
/** How often the box looks in its folder for what none of its downloads names. */
const STRAY_MS = 1500;

interface Download {
  readonly name: string;
  readonly guid: string;
  /** The name Chrome gave the file, as it gave it: what the type check reads (rule 137). */
  readonly suggested: string;
  /** That name as a record writes it (rule 138). */
  readonly file: string;
  window: string | undefined;
  state: DownloadRecord["state"];
  size: number;
  type?: DownloadType;
  why?: DownloadRefusal;
}

export interface DownloadsOptions {
  /** The box's own folder Chrome saves into, which no page, view or archive reaches (rule 136). */
  readonly folder: string;
  /** The folder a read's context saves into (rule 64), which the box empties and no record names; none keeps it apart from `folder`. */
  readonly reads?: string;
  /** The most bytes a kept download holds; the spec's 10 MiB, which a test may lower. */
  readonly maxBytes?: number;
  /** How often it looks for strays (below); a test may shorten it. */
  readonly strayMs?: number;
}

/** Which window a frame's tab is in, by the frame's id; undefined when no tab holds it. */
export type WindowOfFrame = (frameId: string) => Promise<string | undefined>;

/** Chrome's id for a download (a GUID) when a file is named by it, with or without the `.crdownload` of one still coming. */
const CHROME_ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.crdownload)?$/i;

function chromeIdOf(name: string): string | undefined {
  return name.match(CHROME_ID)?.[1];
}

export class Downloads {
  readonly #folder: string;
  readonly #reads: string | undefined;
  readonly #max: number;
  readonly #strayMs: number;
  readonly #byGuid = new Map<string, Download>();
  readonly #byName = new Map<string, Download>();
  /** What the last look found in the folder that no download names: deleted if the next look finds it too. */
  #strays = new Set<string>();
  /** A look at the folder that is still going: the next one waits for it. */
  #looking: Promise<void> | undefined;
  #watch: NodeJS.Timeout | undefined;
  #next = 1;
  #cdp: Cdp | undefined;
  #off: (() => void) | undefined;
  #windowOf: WindowOfFrame = async () => undefined;

  constructor(options: DownloadsOptions) {
    this.#folder = options.folder;
    this.#reads = options.reads;
    this.#max = options.maxBytes ?? MAX_DOWNLOAD_BYTES;
    this.#strayMs = options.strayMs ?? STRAY_MS;
  }

  /**
   * A new run of Chrome: every download goes to the box's folder, named by Chrome's id for it, and Chrome tells the broker of each. A download
   * the Chrome before was still saving went with it (rule 138).
   */
  async attach(cdp: Cdp, windowOf: WindowOfFrame): Promise<void> {
    this.#off?.();
    for (const download of this.#byGuid.values()) {
      if (download.state === "coming") {
        await this.#fail(download);
      }
    }
    this.#cdp = cdp;
    this.#windowOf = windowOf;
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    this.#off = cdp.on((event) => this.#event(event));
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: this.#folder, eventsEnabled: true });
    this.#watch ??= setInterval(() => void this.#clearStrays(), this.#strayMs).unref();
  }

  /**
   * Chrome saves downloads of its own into the folder too (the optimization guide's models, tens of MB each, about twenty seconds after it starts);
   * DevTools never tells the box of them, so no record names them and nothing cancels them, and a slow host leaves one in the folder for as long as
   * it takes to finish. A stray is only a file Chrome has given a download's id for a name (`<id>` or `<id>.crdownload`) that no live record holds,
   * found by two looks one after the other (a tab's download is named as it begins, before its file is made): it is cancelled by that id and
   * deleted. A download the box ended while it still came, which Chrome finished before it heard the cancel, is one of them too. A file with any
   * other name is not provably finished with, such as the temporary file Chrome makes in this folder before it renames it to the id
   * (`.com.google.Chrome.*`, held for longer than a look by a stalled host): the timer leaves it alone, and `sweep` and `stop` delete it when no
   * tab's download is mid-rename.
   */
  #clearStrays(): Promise<void> {
    this.#looking ??= this.#look().finally(() => {
      this.#looking = undefined;
    });
    return this.#looking;
  }

  async #look(): Promise<void> {
    const names = await readdir(this.#folder).catch(() => [] as string[]);
    const found = new Set<string>();
    for (const name of names) {
      const guid = chromeIdOf(name);
      if (guid === undefined || this.#holds(guid)) {
        continue;
      }
      if (!this.#strays.has(name)) {
        found.add(name);
        continue;
      }
      await this.#cancel(guid);
      // The cancel takes a while, in which a download's begin may have named it: judge by the records as they are now.
      if (!this.#holds(guid)) {
        await rm(join(this.#folder, name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
    this.#strays = found;
  }

  /** Whether a download that is coming or kept has this id; a refused or failed one is not held, what it saved is deleted. */
  #holds(guid: string): boolean {
    const state = this.#byGuid.get(guid)?.state;
    return state === "coming" || state === "done";
  }

  /** The records of a window, at most the 20 oldest (rule 139). */
  list(window: string | undefined): readonly DownloadRecord[] {
    return [...this.#byName.values()]
      .filter((download) => download.window !== undefined && download.window === window)
      .slice(0, MAX_LISTED_DOWNLOADS)
      .map(recordOf);
  }

  /**
   * Deletes what the folder holds that no record names, such as what Chrome began saving for a read's context before it refused it (rule
   * 64): only the box's own downloads stay in the folder.
   */
  async sweep(): Promise<void> {
    if (this.#reads !== undefined) {
      await rm(this.#reads, { recursive: true, force: true }).catch(() => undefined);
    }
    const names = await readdir(this.#folder).catch(() => [] as string[]);
    const known = new Set([...this.#byGuid.keys()]);
    for (const name of names) {
      if (!known.has(name.replace(/\.crdownload$/, ""))) {
        await rm(join(this.#folder, name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /** One part of a done download's bytes (rule 140); `not_found` for none held, one not done, or a part past its last. */
  async part(name: string, part: number): Promise<Uint8Array> {
    const download = this.#byName.get(name);
    if (download?.state !== "done" || part > Math.ceil(download.size / DOWNLOAD_PART_BYTES)) {
      throw refused("not_found");
    }
    const file = await open(this.#path(download), "r");
    try {
      const bytes = new Uint8Array(Math.min(DOWNLOAD_PART_BYTES, download.size - (part - 1) * DOWNLOAD_PART_BYTES));
      const { bytesRead } = await file.read(bytes, 0, bytes.length, (part - 1) * DOWNLOAD_PART_BYTES);
      return bytes.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }

  /** `download_end` (rule 141): cancelled if it still comes, its bytes deleted, its record dropped; nothing for one not held. */
  async end(name: string): Promise<void> {
    const download = this.#byName.get(name);
    if (download === undefined) {
      return;
    }
    this.#byName.delete(name);
    this.#byGuid.delete(download.guid);
    if (download.state === "coming") {
      await this.#cancel(download.guid);
    }
    await this.#remove(download);
  }

  /**
   * A read's context (rule 64) saves into the reads' folder, made afresh, never the downloads' folder; with no such folder it is told to refuse.
   * `eventsEnabled` belongs to Chrome's one DevTools session, not to a context: a call that leaves it out turns the download events off for every tab as
   * well, and the box then neither sees, caps, types nor records their downloads. So it is always sent, and a context Chrome won't confine fails the read:
   * its page would save wherever Chrome's profile says.
   */
  async keepOutOf(browserContextId: string): Promise<void> {
    if (this.#cdp === undefined) {
      throw failed("failed");
    }
    if (this.#reads !== undefined) {
      await mkdir(this.#reads, { recursive: true, mode: 0o700 });
    }
    const behavior = this.#reads === undefined ? { behavior: "deny" } : { behavior: "allowAndName", downloadPath: this.#reads };
    await this.#cdp.send("Browser.setDownloadBehavior", { ...behavior, browserContextId, eventsEnabled: true }).catch(() => {
      throw failed("failed");
    });
  }

  /** The box stops: nothing it held of a download outlives it (rule 3). */
  async stop(): Promise<void> {
    clearInterval(this.#watch);
    this.#watch = undefined;
    this.#off?.();
    for (const download of [...this.#byName.values()]) {
      await this.end(download.name);
    }
    await rm(this.#folder, { recursive: true, force: true }).catch(() => undefined);
    await this.sweep();
  }

  #event({ method, params, sessionId }: CdpEvent): void {
    // Chrome tells the browser's own session of downloads, never a page's.
    if (sessionId !== undefined) {
      return;
    }
    if (method === "Browser.downloadWillBegin") {
      this.#begin(params);
    } else if (method === "Browser.downloadProgress") {
      this.#progress(params);
    }
  }

  #begin(params: Readonly<Record<string, unknown>>): void {
    const guid = typeof params.guid === "string" ? params.guid : "";
    if (guid === "" || this.#byGuid.has(guid)) {
      return;
    }
    if (this.#next > MAX_DOWNLOADS) {
      void this.#cancel(guid).then(() => rm(join(this.#folder, guid), { force: true }).catch(() => undefined));
      return;
    }
    const suggested = typeof params.suggestedFilename === "string" ? params.suggestedFilename : "";
    const file = writtenName(suggested, MAX_FILE);
    const download: Download = {
      name: `d${this.#next++}`,
      guid,
      suggested,
      file: file === "" ? "download" : file,
      window: undefined,
      state: "coming",
      size: 0,
    };
    this.#byGuid.set(guid, download);
    this.#byName.set(download.name, download);
    // One no tab's page began, as a read's context's (rule 64), is no window's: it is cancelled, and nothing of it is kept.
    const placed = typeof params.frameId === "string" ? this.#windowOf(params.frameId).catch(() => undefined) : Promise.resolve(undefined);
    void placed.then(async (window) => {
      download.window = window;
      if (window === undefined) {
        await this.end(download.name);
      }
    });
  }

  /**
   * A file the box made of a tab's page, the PDF of one that asked to print (rule 137): a download of the window of the frame `frameId`, named as any is
   * and kept or refused by the same rules. Its name when it is kept; undefined when it is refused, failed, of no window or past `d9999`.
   */
  async made(frameId: string, suggested: string, bytes: Uint8Array): Promise<string | undefined> {
    if (this.#next > MAX_DOWNLOADS) {
      return undefined;
    }
    const file = writtenName(suggested, MAX_FILE);
    const download: Download = {
      name: `d${this.#next++}`,
      guid: randomUUID(),
      suggested,
      file: file === "" ? "download" : file,
      window: undefined,
      state: "coming",
      size: bytes.length,
    };
    this.#byGuid.set(download.guid, download);
    this.#byName.set(download.name, download);
    download.window = await this.#windowOf(frameId).catch(() => undefined);
    if (download.window === undefined) {
      await this.end(download.name);
      return undefined;
    }
    try {
      await mkdir(this.#folder, { recursive: true, mode: 0o700 });
      await writeFile(this.#path(download), bytes, { mode: 0o600 });
    } catch {
      await this.#fail(download);
      return undefined;
    }
    await this.#settle(download);
    // Only a file kept is named: one refused or failed stays a record of what came of it, and the line says no PDF was made.
    return download.state === "done" ? download.name : undefined;
  }

  #progress(params: Readonly<Record<string, unknown>>): void {
    const download = this.#byGuid.get(typeof params.guid === "string" ? params.guid : "");
    if (download?.state !== "coming") {
      return;
    }
    const received = count(params.receivedBytes);
    download.size = received;
    switch (params.state) {
      case "inProgress":
        // Chrome says the whole size when the site gave one, and what it has saved so far either way: past the cap, it stops there.
        if (count(params.totalBytes) > this.#max || received > this.#max) {
          void this.#refuse(download, "size", true);
        }
        return;
      case "completed":
        void this.#settle(download);
        return;
      case "canceled":
        void this.#fail(download);
        return;
      default:
        return;
    }
  }

  // A download Chrome finished: kept when the file is small enough and of a type the box keeps, refused and deleted otherwise (rule 137).
  async #settle(download: Download): Promise<void> {
    try {
      const path = this.#path(download);
      const info = await stat(path);
      if (info.size > this.#max) {
        await this.#refuse(download, "size", false);
        return;
      }
      const type = downloadType(download.suggested, await readFile(path));
      if (type === undefined) {
        await this.#refuse(download, "type", false);
        return;
      }
      download.size = info.size;
      download.type = type;
      download.state = "done";
    } catch {
      await this.#fail(download);
    }
  }

  async #refuse(download: Download, why: DownloadRefusal, coming: boolean): Promise<void> {
    download.state = "refused";
    download.why = why;
    if (coming) {
      await this.#cancel(download.guid);
    }
    await this.#remove(download);
  }

  async #fail(download: Download): Promise<void> {
    download.state = "failed";
    await this.#remove(download);
  }

  async #cancel(guid: string): Promise<void> {
    await this.#cdp?.send("Browser.cancelDownload", { guid }, { timeoutMs: 2000 }).catch(() => undefined);
  }

  // What Chrome saved of a download, and the part it saves to while it comes.
  async #remove(download: Download): Promise<void> {
    for (const path of [this.#path(download), `${this.#path(download)}.crdownload`]) {
      await rm(path, { force: true }).catch(() => undefined);
    }
  }

  #path(download: Download): string {
    return join(this.#folder, download.guid);
  }
}

function recordOf(download: Download): DownloadRecord {
  const base = { download: download.name, file: download.file, size: download.size };
  if (download.state === "done" && download.type !== undefined) {
    return { ...base, state: "done", type: download.type };
  }
  if (download.state === "refused" && download.why !== undefined) {
    return { ...base, state: "refused", why: download.why };
  }
  return { ...base, state: download.state === "failed" ? "failed" : "coming" };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
