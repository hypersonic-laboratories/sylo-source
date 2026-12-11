// The words your Sylo gave a Remote session, kept so a read can tell which `you said:` line of its transcript they are (client protocol, rule 844, capability
// `remote_by_sylo`). The host writes every turn it takes as `you said: <words>` and cannot tell who sent it, so the origin lives here: the desk keeps one entry
// for each send, start and resume the loop made (never for a device's own words), and the first read that shows the matching line claims it.
//
// Kept sealed under the object's keys, as the runs are (`remote.runs`): nothing about a person reaches storage in the clear. Bounded: an entry that no line
// claimed is forgotten after a week, a claimed one drops its words, and at most `MAX_SAID` are kept. The words and the source are content: never logged.
import { sameWords } from "@sylo/protocol/client/remote-said";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { Log } from "./log.ts";
import type { RecordContext, Sealer } from "./sealed-store.ts";

/** Where the entries are kept, sealed, in the object's key-value storage. */
const KEY = "remote.said";
/** The most entries kept; the oldest go first. */
export const MAX_SAID = 200;
/** The most bytes of the kept entries once written: the sealed value stays well within what one storage value holds. Unclaimed entries go first, oldest first. */
export const MAX_SAID_BYTES = 256 * 1024;
/** An entry no line claimed is forgotten after this long. */
export const SAID_KEPT_MS = 7 * 24 * 60 * 60_000;
/** The prefix of a transcript line the person's turn is written with (device-host spec, rule 45). */
const YOU_SAID = "you said: ";

// Beside the runs under their own kind: both are the desk's own state, sealed in `core` for the person alone.
const context = (): RecordContext => ({ use: "record", scope: "core", kind: "remote-runs", id: "said", version: 1 });

/** One send the loop made. `line` is the number of the transcript line that claimed it; once it has, the words are no longer needed and are dropped. */
export interface SaidEntry {
  /** The send's idempotency key: a retry of the same send is one entry. */
  readonly id: string;
  readonly hostId: string;
  /** The run id or the session uuid whose transcript the words are in. */
  readonly target: string;
  /** The words, until a line claims them. */
  text?: string | undefined;
  /** The newest line number known for the target when the words went: a line at or before it is never claimed. */
  readonly after: number;
  readonly at: number;
  /** The work that asked, when it is known. */
  readonly from?: WorkSource;
  /** Words to a run, kept past the claim of the run's own line until the host names the session the run writes (`link`), so that transcript's line can be marked too. */
  readonly keep?: true;
  line?: number;
}

/** What marks the lines of a page: the index of each line your Sylo sent and the work that asked, in order. */
export type SaidMarks = { readonly at: number; readonly from?: WorkSource }[];

interface Kept {
  readonly entries: SaidEntry[];
}

export interface SaidHost {
  /** The sealing of the object's keys, while the `core` scope is held; plain for a dev user's plaintext Sylo. */
  sealer(): Pick<Sealer, "seal" | "open"> | undefined;
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  now(): number;
  log: Log;
  failed(error: unknown): void;
}

export class SaidLedger {
  readonly #host: SaidHost;
  #entries: SaidEntry[] = [];
  #loaded: boolean = false;
  #dirty: boolean = false;
  #unreadable: boolean = false;
  #unsaved: boolean = false;

  constructor(host: SaidHost) {
    this.#host = host;
  }

  /** Keeps one send, once: a send kept under the same id is not kept again. */
  keep(entry: SaidEntry): void {
    this.#load();
    if (this.#entries.some((each) => each.id === entry.id)) {
      return;
    }
    this.#entries.push(entry);
    this.#prune();
    this.#save();
  }

  /**
   * The host named the session a run writes (`, host run <id>` of its listing): the words given to the run are also the words of that session's transcript, which a
   * device that lists by session reads. Each such entry is kept once more under the session, its words unclaimed there.
   */
  link(hostId: string, run: string, session: string): void {
    this.#load();
    const twins = this.#entries.filter(
      (each) => each.hostId === hostId && each.target === run && each.keep === true && each.text !== undefined && !this.#has(`${each.id}@${session}`),
    );
    for (const each of twins) {
      const { line: _line, ...rest } = each;
      this.#entries.push({ ...rest, id: `${each.id}@${session}`, target: session, after: each.after });
    }
    if (twins.length > 0) {
      this.#prune();
      this.#save();
    }
  }

  #has(id: string): boolean {
    return this.#entries.some((each) => each.id === id);
  }

  /**
   * A page of `target`'s transcript on `hostId` was read (`lines` with the number the host gave each, which `numbers` holds): the oldest unclaimed entry of the
   * target claims the first line of the page that says its words and comes after the newest line it knew, one line for one entry. Returns the marks of the page:
   * every line of it that any entry, claimed now or before, has claimed.
   */
  marksOf(hostId: string, target: string, lines: readonly string[], numbers: readonly number[]): SaidMarks {
    this.#load();
    const mine = this.#entries.filter((each) => each.hostId === hostId && each.target === target);
    if (mine.length === 0) {
      return [];
    }
    const claimed = mine.filter((entry) => this.#claim(entry, mine, lines, numbers)).length;
    if (claimed > 0) {
      this.#save();
      this.#host.log("remote.load", { what: "said", claimed });
    }
    const marks: { at: number; from?: WorkSource }[] = [];
    for (const [index, line] of lines.entries()) {
      const entry = line.startsWith(YOU_SAID) ? mine.find((each) => each.line !== undefined && each.line === numbers[index]) : undefined;
      if (entry !== undefined) {
        marks.push(entry.from === undefined ? { at: index } : { at: index, from: entry.from });
      }
    }
    return marks;
  }

  /** Whether `entry` claimed a line of the page now: the first that says its words, comes after the newest line it knew, and no other entry of the target has. */
  #claim(entry: SaidEntry, mine: readonly SaidEntry[], lines: readonly string[], numbers: readonly number[]): boolean {
    if (entry.line !== undefined || entry.text === undefined) {
      return false;
    }
    const words = entry.text;
    const taken = new Set(mine.flatMap((each) => (each.line === undefined ? [] : [each.line])));
    const at = lines.findIndex((line, index) => {
      const number = numbers[index] ?? 0;
      return number > entry.after && !taken.has(number) && line.startsWith(YOU_SAID) && sameWords(words, line.slice(YOU_SAID.length));
    });
    if (at < 0) {
      return false;
    }
    entry.line = numbers[at] as number;
    if (entry.keep !== true) {
      entry.text = undefined;
    }
    return true;
  }

  /**
   * The runs and sessions that the work `by` accepts gave words since `since`, by id, newest first (a record is kept for each send, start and carry-on that was not refused).
   * Read for who the person's "it" can mean (`RemoteDesk.givenByChat`); the words themselves are never read out.
   */
  targetsSince(since: number, by: (from: WorkSource | undefined) => boolean): string[] {
    this.#load();
    return this.#entries
      .filter((each) => each.at >= since && by(each.from))
      .sort((a, b) => b.at - a.at)
      .map((each) => each.target);
  }

  /** The entries held now, for tests: their count only. */
  get size(): number {
    return this.#entries.length;
  }

  #prune(): void {
    const now = this.#host.now();
    this.#entries = this.#entries.filter((each) => each.line !== undefined || now - each.at < SAID_KEPT_MS);
    for (const each of this.#entries) {
      if (each.line !== undefined && each.text !== undefined && now - each.at >= SAID_KEPT_MS) {
        each.text = undefined;
      }
    }
    if (this.#entries.length > MAX_SAID) {
      this.#entries = this.#entries.slice(this.#entries.length - MAX_SAID);
    }
    // A byte budget on what is written: the words of an unclaimed entry are the bulk, so those go first, oldest first, then the oldest of the rest.
    let bytes = this.#bytes();
    for (const claimed of [false, true]) {
      while (bytes > MAX_SAID_BYTES) {
        const at = this.#entries.findIndex((each) => (each.line !== undefined) === claimed);
        if (at < 0) {
          break;
        }
        this.#entries.splice(at, 1);
        bytes = this.#bytes();
      }
    }
  }

  #bytes(): number {
    return new TextEncoder().encode(JSON.stringify({ entries: this.#entries })).length;
  }

  /** Reads what was kept, once the keys allow; what happened in memory meanwhile wins. */
  #load(): void {
    const sealer = this.#host.sealer();
    if (sealer === undefined) {
      return;
    }
    if (!this.#loaded) {
      this.#loaded = this.#read(sealer);
    }
    if (this.#loaded && this.#dirty) {
      this.#prune();
      this.#save();
    }
  }

  #read(sealer: Pick<Sealer, "seal" | "open">): boolean {
    const kept = this.#host.kv.get(KEY);
    if (!(kept instanceof Uint8Array || kept instanceof ArrayBuffer)) {
      return true;
    }
    try {
      const saved = JSON.parse(new TextDecoder().decode(sealer.open(context(), new Uint8Array(kept)))) as Kept;
      const held = new Set(this.#entries.map((each) => each.id));
      this.#entries = [...saved.entries.filter((each) => !held.has(each.id)), ...this.#entries];
      return true;
    } catch (error) {
      this.#host.log("remote.load", { what: "said", result: "unreadable" });
      if (!this.#unreadable) {
        this.#unreadable = true;
        this.#host.failed(error);
      }
      return false;
    }
  }

  #save(): void {
    const sealer = this.#host.sealer();
    if (sealer === undefined || !this.#loaded) {
      this.#dirty = true;
      return;
    }
    // A save that fails (the keys went, the value was refused) never fails the work that asked for it: the host already took the words, and an error here would
    // invite a second send. The entries stay in memory and are written the next time.
    try {
      const kept: Kept = { entries: this.#entries };
      this.#host.kv.put(KEY, sealer.seal(context(), new TextEncoder().encode(JSON.stringify(kept))));
      this.#dirty = false;
      this.#unsaved = false;
    } catch (error) {
      this.#dirty = true;
      this.#host.log("remote.load", { what: "said", result: "unsaved" });
      if (!this.#unsaved) {
        this.#unsaved = true;
        this.#host.failed(error);
      }
    }
  }
}
