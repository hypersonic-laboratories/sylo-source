// The person's marks on Remote's sessions (the client protocol, rules 1079 and 1080; capability `remote_marks`): a name they gave a session, whether they archived it and
// whether they deleted it, kept by their Sylo for every device. A device's `remote_mark` changes the mark of one session on one computer, each member present replacing the
// one kept and each left out staying, in the order frames arrive, the last winning; every connection that speaks the capability is then told the whole set.
//
// The set is the person's content (a name is theirs), so it is one record sealed to `core` and kept in a value of the object's storage, as the people they have written to
// are (`correspondents.ts`): opened only under a key, never in the outbox, so the backend holds none. A Sylo with no sealer (local development) keeps it in the clear.
// A sealed Sylo without keys holds the changes it is sent in memory only, in order, until a session brings keys. No log holds a name, a key or a computer: counts and codes.
//
// Called inside the order frames are handled in, so its changes need no order of their own.
import {
  MAX_REMOTE_MARKS,
  MAX_REMOTE_MARKS_BYTES,
  type RemoteMarkFrame,
  type RemoteMarksFrame,
  remoteMarkBytes,
  remoteMarksFrameSchema,
} from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import { type RecordContext, type Sealer, wantsKey } from "./sealed-store.ts";

/** Where the set sits in the object's storage. */
export const REMOTE_MARKS_KEY = "remote.marks";

/** The most changes held in memory while the object holds no keys: a device sends the rest again after its sync (rule 1080). */
const MAX_HELD_CHANGES = 32;

const CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "remote-marks", id: "set", version: 1 });

/** One session's mark as kept: the computer, the session's key, and what the person set, with the times the server took them. */
export type KeptMark = RemoteMarksFrame["marks"][number];

/** What a read of the set answers, for the loop's own listing of sessions (rule 1080). */
export interface MarkLookup {
  /** Whether the person deleted this session. */
  deleted(hostId: string, key: string): boolean;
  /** The name the person gave this session, or undefined. */
  nameOf(hostId: string, key: string): string | undefined;
  /** Whether the person archived this session (or their Sylo did for them). Absent: none is. */
  archived?(hostId: string, key: string): boolean;
}

export interface RemoteMarksHost {
  /** The object's own key-value storage. */
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  /** The object's keys; none for a plaintext Sylo, which keeps the set in the clear. */
  readonly sealer: Sealer | undefined;
  readonly now: () => number;
  /** Tells every connection that speaks `remote_marks` and has had its sync. */
  readonly broadcast: (frame: RemoteMarksFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
}

/** What became of a device's `remote_mark`: kept and told, held for keys, or refused because the set kept cannot be opened and is left as it is. */
export type RemoteMarkOutcome = "kept" | "held" | "refused";

const NONE: MarkLookup = Object.freeze({ deleted: () => false, nameOf: () => undefined });

function slot(hostId: string, key: string): string {
  return `${hostId}\n${key}`;
}

/** When a session is archived after a change: as it was when the change leaves it, the time it was first archived when it archives it again, none when it takes it back. */
function archivedAfter(was: number | undefined, change: boolean | undefined, at: number): number | undefined {
  if (change === undefined) {
    return was;
  }
  return change ? (was ?? at) : undefined;
}

/**
 * The mark after a change at `at`: a name set or (with `null`) taken away, an archive set (keeping the time it already has) or taken back, and a delete, which nothing takes
 * away. A mark of no name, no archive and no delete is still a mark: it tells the other devices the session has none now.
 */
export function marked(before: KeptMark | undefined, change: RemoteMarkFrame, at: number): KeptMark {
  const name = change.name === undefined ? before?.name : (change.name ?? undefined);
  const archived = archivedAfter(before?.archived, change.archived, at);
  const deleted = before?.deleted ?? (change.deleted === true ? at : undefined);
  // read only ever goes up: a device that was behind cannot unread what another read
  const read = change.read === undefined ? before?.read : Math.max(before?.read ?? 0, change.read);
  return {
    hostId: change.hostId,
    key: change.key,
    ...(name === undefined ? {} : { name }),
    ...(archived === undefined ? {} : { archived }),
    ...(deleted === undefined ? {} : { deleted }),
    ...(read === undefined ? {} : { read }),
    at: Math.max(at, (before?.at ?? 0) + 1),
  };
}

/**
 * The set cut to `MAX_REMOTE_MARKS` marks and `MAX_REMOTE_MARKS_BYTES` bytes, so the frame that tells it always fits (rule 1080). One rule: the mark just changed (`newest`) is
 * never the one dropped; room is made by dropping the oldest mark that is not deleted, by `at`, and only when none else is left the oldest deleted one. A deleted session
 * whose mark goes may show again if its computer still lists it, which takes a set of hundreds of sessions all deleted or changed after it.
 */
export function bounded(marks: readonly KeptMark[], newest?: KeptMark): KeptMark[] {
  const kept = [...marks];
  let bytes = kept.reduce((total, mark) => total + remoteMarkBytes(mark), 0);
  // 0: a mark that holds only what was read, 1: a name or an archive, 2: a delete; the oldest of the lowest rank goes first
  const rank = (mark: KeptMark): number => {
    if (mark.deleted !== undefined) {
      return 2;
    }
    return mark.name === undefined && mark.archived === undefined ? 0 : 1;
  };
  const oldest = (of: number): number => {
    let index = -1;
    for (const [at, mark] of kept.entries()) {
      if (mark !== newest && rank(mark) === of && (index === -1 || mark.at < (kept[index]?.at ?? 0))) {
        index = at;
      }
    }
    return index;
  };
  while (kept.length > MAX_REMOTE_MARKS || bytes > MAX_REMOTE_MARKS_BYTES) {
    const index = [0, 1, 2].map(oldest).find((found) => found !== -1) ?? -1;
    if (index === -1) {
      break;
    }
    const [dropped] = kept.splice(index, 1);
    bytes -= dropped === undefined ? 0 : remoteMarkBytes(dropped);
  }
  return kept;
}

export class RemoteMarks {
  readonly #host: RemoteMarksHost;
  readonly #log: Log;
  /** The changes held for keys, in the order they came. */
  readonly #held: RemoteMarkFrame[] = [];

  constructor(host: RemoteMarksHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** A device's `remote_mark`: kept and the set told, or held for the keys it needs. */
  set(frame: RemoteMarkFrame): RemoteMarkOutcome {
    const members =
      (frame.name === undefined ? 0 : 1) + (frame.archived === undefined ? 0 : 1) + (frame.deleted === undefined ? 0 : 1) + (frame.read === undefined ? 0 : 1);
    const outcome = this.#keep(frame);
    if (outcome === "kept") {
      this.#log("marks.set", { outcome: "kept", members });
      return "kept";
    }
    if (outcome === "broken") {
      this.#log("marks.set", { outcome: "refused", members });
      return "refused";
    }
    this.#hold(frame);
    this.#log("marks.set", { outcome: "held", members });
    this.#host.rekey();
    return "held";
  }

  /** The `remote_marks` frame of a sync: the set the server keeps, empty while no session has a mark (a device then knows to send the marks it holds), none while it cannot be read. */
  syncFrame(): RemoteMarksFrame | undefined {
    const marks = this.#read();
    return typeof marks === "string" ? undefined : { type: "remote_marks", marks };
  }

  /** The set as the loop reads it, once: a lookup that knows no deleted session and no name where the set cannot be read now. */
  lookup(): MarkLookup {
    const marks = this.#read();
    if (typeof marks === "string" || marks.length === 0) {
      return NONE;
    }
    const by = new Map(marks.map((mark) => [slot(mark.hostId, mark.key), mark]));
    return {
      deleted: (hostId, key) => by.get(slot(hostId, key))?.deleted !== undefined,
      nameOf: (hostId, key) => by.get(slot(hostId, key))?.name,
      archived: (hostId, key) => by.get(slot(hostId, key))?.archived !== undefined,
    };
  }

  /** A session brought keys: the changes held meanwhile are kept, in the order they came. */
  unlocked(): void {
    const held = this.#held.splice(0);
    for (const [index, change] of held.entries()) {
      const outcome = this.#keep(change);
      if (outcome === "locked") {
        // This change and the ones after it wait for the next session (a device sends again what was lost, rule 1080).
        this.#held.push(...held.slice(index));
        return;
      }
      if (outcome === "broken") {
        // The set cannot be opened and is left as it is: the changes held are dropped, a device sends again what it keeps once the set reads.
        return;
      }
    }
  }

  /** The keys went: what was held for them is dropped, as nothing of the person stays in memory. */
  forget(): void {
    this.#held.length = 0;
  }

  #hold(change: RemoteMarkFrame): void {
    if (this.#held.length >= MAX_HELD_CHANGES) {
      this.#held.shift();
    }
    this.#held.push(change);
  }

  #keep(change: RemoteMarkFrame): "kept" | "locked" | "broken" {
    const before = this.#read();
    if (typeof before === "string") {
      return before;
    }
    const now = this.#host.now();
    const was = before.find((mark) => mark.hostId === change.hostId && mark.key === change.key);
    const changed = marked(was, change, now);
    const next = bounded([...before.filter((mark) => mark !== was), changed], changed);
    if (!this.#write(next)) {
      return "locked";
    }
    this.#host.broadcast({ type: "remote_marks", marks: next });
    return "kept";
  }

  /**
   * The set kept, oldest change first; empty before any is kept; "locked" while the keys cannot open it (a session brings them); "broken" when a value is kept and will not open
   * under the keys held, which a change must not write over (no log holds more than this word). A value that opens and is no set of ours starts again, as the people written to do.
   */
  #read(): KeptMark[] | "locked" | "broken" {
    const held = this.#host.kv.get(REMOTE_MARKS_KEY);
    if (held === undefined) {
      return [];
    }
    let text: string | undefined;
    try {
      text = this.#host.sealer === undefined ? (held as string) : this.#opened(held);
    } catch (error) {
      if (wantsKey(error)) {
        return "locked";
      }
      this.#log("marks.unreadable", {});
      return "broken";
    }
    if (text === undefined) {
      return "locked";
    }
    try {
      const read = remoteMarksFrameSchema.safeParse(typeof text === "string" ? JSON.parse(text) : text);
      if (read.success) {
        return read.data.marks;
      }
    } catch {
      // not JSON: handled as no set
    }
    this.#log("marks.unread", {});
    return [];
  }

  /** The text a sealed value opens to, or undefined without a key. */
  #opened(held: unknown): string | undefined {
    const sealer = this.#host.sealer;
    if (sealer === undefined) {
      return undefined;
    }
    if (!(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
      throw new TypeError("not a sealed value");
    }
    const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
    return new TextDecoder().decode(sealer.open(CONTEXT, bytes));
  }

  #write(marks: readonly KeptMark[]): boolean {
    const text = JSON.stringify({ type: "remote_marks", marks });
    const sealer = this.#host.sealer;
    if (sealer === undefined) {
      this.#host.kv.put(REMOTE_MARKS_KEY, text);
      return true;
    }
    try {
      this.#host.kv.put(REMOTE_MARKS_KEY, sealer.seal(CONTEXT, new TextEncoder().encode(text)));
      return true;
    } catch (error) {
      if (!wantsKey(error)) {
        this.#host.failed(error);
      }
      return false;
    }
  }
}
