// "Download your data" on this device: one export at a time, from a press to the file handed to the person. It reads with the session's
// backend token as this device, writes the archive straight to a file of the app's own (or the page's memory on the web), says how far it
// has got, and stops at a cancel. The file never outlives what it was made for: whatever the way out (handed over, dismissed, failed,
// cancelled), the folder it is in is emptied, at once or, where the system may still be reading it, a while after (`ExportFiles`); and
// whatever is left when the app closed goes when a session next starts or ends. Nothing here is logged: an export's counts are its own.
import { t } from "@lingui/core/macro";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { BackendTarget } from "../recovery/backend.ts";
import type { UnlockLogSnapshot } from "../unlock-log/unlock-log-core.ts";
import { entryWords } from "../unlock-log/words.ts";
import { assemble, ExportCancelled, type ExportCounts, ExportFailed, type ExportProgress } from "./assemble.ts";
import type { ExportDocuments } from "./documents.ts";
import { backendRecords, fetchDevices, fetchRecordCount, type RecordOpener } from "./records.ts";
import type { ExportShown } from "./shown.ts";
import { archiveName, type LogLine } from "./writing.ts";
import { type ExportSink, ZipWriter } from "./zip.ts";

/** What exporting needs of this device: its id and account, and its keys to open records. `AppDevice` has all of it. */
export interface ExportDevice extends RecordOpener {
  readonly id: Uint8Array;
  account(): Uint8Array;
}

/** Where an export reads: this device, when it is the session's account's, and the backend with the session's token. */
export interface ExportSource {
  readonly device: () => Promise<ExportDevice | undefined>;
  readonly target: BackendTarget;
}

/** A file being written, and what becomes of it. */
export interface ExportFile {
  readonly sink: ExportSink;
  /** The file whole, to hand over. */
  close(): Promise<void>;
}

/** How a file reached the person: as the hand-over says (the share sheet, or a download on the web). */
export type HandOver = "shared" | "offered" | "downloaded" | "dismissed";

/** Where a downloaded file went, as the desktop app says: its name, its folder's name ("Downloads") and the file manager's ("Finder"). */
export interface SavedAt {
  readonly name: string;
  readonly folder: string;
  readonly manager: string;
}

/** Where this device writes the file, and how it hands it over: the platform's part. */
export interface ExportFiles {
  /** A new file named `name`, in a folder of its own that holds nothing else. */
  create(name: string): Promise<ExportFile>;
  handOver(file: ExportFile, name: string, mime: string): Promise<HandOver>;
  /** Where the download just handed over (at `since`, in ms) was saved, where the device can tell: the desktop app's window alone. */
  saved?(since: number): Promise<SavedAt | undefined>;
  /** Shows the file `saved` told of in the system's file manager; whether it did. */
  reveal?(): Promise<boolean>;
  /** Empties the folder, now. */
  clear(): void;
  /** Empties it once the app the person picked in the sheet has had time to read the file (Android, where the sheet can't say). */
  clearLater(): void;
}

/** What one export is made of, asked for when it starts. */
export interface ExportAsk {
  readonly source: ExportSource;
  /** This device's platform, and how the file names it. */
  readonly madeOn: { readonly platform: string; readonly words: string };
  /** What your Sylo shows this device now, when it is connected. */
  readonly shown?: () => ExportShown | undefined;
  /** The documents your Sylo wrote, read from its connection (core/export/documents.ts); absent or undefined when this device isn't connected to it. */
  readonly documents?: () => ExportDocuments | undefined;
  /** The Unlock Log as this device checked it, or why it can't. */
  readonly unlockLog?: () => Promise<readonly LogLine[] | string>;
  /** Whether the account's purge is done (the deletion's own word): nothing is read or kept from then on. A pending deletion changes nothing. */
  readonly deleted?: () => boolean;
}

/** The account was deleted: there is nothing left to read, and nothing is kept of what was. */
export class AccountDeleted extends Error {
  override readonly name = "AccountDeleted";
}

export type ExportState =
  | { readonly status: "idle" }
  | { readonly status: "packing"; readonly progress: ExportProgress; readonly cancelling: boolean }
  /** The file is with the share sheet, or downloading. */
  | { readonly status: "handing" }
  | { readonly status: "done"; readonly how: HandOver; readonly counts: ExportCounts; readonly saved?: SavedAt }
  | { readonly status: "cancelled" }
  /** `reached`: how far it got before it failed; `code`: why, content-free. */
  | { readonly status: "failed"; readonly code: string; readonly reached?: ExportProgress };

const ZIP = "application/zip";
const START: ExportProgress = { phase: "reading", records: 0, written: 0, kept: 0 };
const SCOPES = ["conversation", "core", "connectors"] as const;

export class ExportCore {
  readonly #files: ExportFiles;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  #state: ExportState = { status: "idle" };

  constructor(files: ExportFiles, now: () => number = Date.now) {
    this.#files = files;
    this.#now = now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): ExportState => this.#state;

  /** Whether an export is on its way: packing, or with the share sheet. */
  get isBusy(): boolean {
    return this.#state.status === "packing" || this.#state.status === "handing";
  }

  /** Starts an export, unless one is on its way. Settles once it is over, however it went: the state says how. */
  async start(ask: ExportAsk): Promise<void> {
    if (this.isBusy) {
      return;
    }
    this.#set({ status: "packing", progress: START, cancelling: false });
    // whatever an earlier export left goes before anything is written
    this.#files.clear();
    let file: ExportFile | undefined;
    try {
      const now = this.#now();
      const name = archiveName(now);
      const made = await this.#make(ask, now, async () => {
        file = await this.#files.create(name);
        return file;
      });
      if (made === undefined || file === undefined) {
        return;
      }
      // a cancel that came as the last page was written still holds: nothing is handed over
      this.#check();
      this.#gone(ask);
      await file.close();
      this.#set({ status: "handing" });
      const handedAt = this.#now();
      const how = await this.#files.handOver(file, name, ZIP);
      const saved = how === "downloaded" ? await this.#saved(handedAt) : undefined;
      this.#set({ status: "done", how, counts: made, ...(saved === undefined ? {} : { saved }) });
      if (how === "offered") {
        this.#files.clearLater();
        return;
      }
      this.#files.clear();
    } catch (error) {
      this.#files.clear();
      this.#set(endOf(error));
    }
  }

  /** Shows the downloaded file in the system's file manager, where the device can. */
  async reveal(): Promise<boolean> {
    try {
      return (await this.#files.reveal?.()) === true;
    } catch {
      return false;
    }
  }

  async #saved(since: number): Promise<SavedAt | undefined> {
    try {
      return await this.#files.saved?.(since);
    } catch {
      return undefined;
    }
  }

  /** Stops the export being packed: the partial file goes. Nothing to stop once the file is with the share sheet. */
  cancel(): void {
    if (this.#state.status === "packing" && !this.#state.cancelling) {
      this.#set({ ...this.#state, cancelling: true });
    }
  }

  /** Back to idle after an export is over, so the row reads as it did before it. */
  settle(): void {
    if (!this.isBusy) {
      this.#set({ status: "idle" });
    }
  }

  async #make(ask: ExportAsk, now: number, create: () => Promise<ExportFile>): Promise<ExportCounts | undefined> {
    this.#gone(ask);
    const device = await ask.source.device();
    if (device === undefined) {
      this.#files.clear();
      this.#set({ status: "failed", code: "no_device" });
      return undefined;
    }
    const { target } = ask.source;
    const [about, devices, unlockLog] = await Promise.all([
      fetchRecordCount(target, SCOPES),
      fetchDevices(target).catch(() => "This device couldn't read the devices on your account."),
      ask.unlockLog?.() ?? Promise.resolve(t`This device couldn't read your Unlock Log.`),
    ]);
    this.#check();
    this.#gone(ask);
    const file = await create();
    const shown = ask.shown?.();
    const documents = ask.documents?.();
    return assemble({
      records: backendRecords(target, device),
      zip: new ZipWriter(file.sink, now),
      now,
      madeOn: { id: encodeBase64url(device.id), ...ask.madeOn },
      account: encodeBase64url(device.account()),
      devices,
      unlockLog,
      ...(shown === undefined ? {} : { shown }),
      ...(documents === undefined ? {} : { documents }),
      ...(ask.shown === undefined ? {} : { latest: ask.shown }),
      ...(about === undefined ? {} : { about }),
      progress: (progress) => {
        if (this.#state.status === "packing") {
          this.#set({ ...this.#state, progress });
        }
      },
      cancelled: () => {
        this.#gone(ask);
        return this.#cancelling();
      },
    });
  }

  /** Throws once the account's purge is done: whatever was read goes with the file. */
  #gone(ask: ExportAsk): void {
    if (ask.deleted?.() === true) {
      throw new AccountDeleted("the account was deleted");
    }
  }

  #cancelling(): boolean {
    return this.#state.status === "packing" && this.#state.cancelling;
  }

  #check(): void {
    if (this.#cancelling()) {
      throw new ExportCancelled("cancelled");
    }
  }

  #set(state: ExportState): void {
    this.#state = state;
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

function endOf(error: unknown): ExportState {
  if (error instanceof ExportCancelled) {
    return { status: "cancelled" };
  }
  if (error instanceof ExportFailed) {
    return { status: "failed", code: codeOf(error.cause), reached: error.reached };
  }
  return { status: "failed", code: codeOf(error) };
}

/** A failure as a code, content-free: the error's class. */
function codeOf(error: unknown): string {
  return error instanceof Error && /^\w{1,40}$/.test(error.name) ? error.name : "unknown";
}

/** The Unlock Log as the file lists it, newest first, from a read of its core; or why there is no list. */
export function logLinesOf(snapshot: UnlockLogSnapshot): readonly LogLine[] | string {
  if (snapshot.status === "unavailable") {
    return t`This device can't read your Unlock Log.`;
  }
  if (snapshot.checks.chain?.ok === false) {
    return t`This device didn't show your Unlock Log: its checks found a problem. Open it in Settings to see what.`;
  }
  if (snapshot.status !== "ready") {
    return t`This device couldn't read your Unlock Log just now.`;
  }
  return snapshot.entries.map((entry) => {
    const words = entryWords(entry);
    return {
      seq: entry.seq,
      at: entry.at,
      what: words.what,
      who: words.who,
      ...(words.detail === undefined ? {} : { detail: words.detail }),
      suspect: words.suspect,
    };
  });
}
