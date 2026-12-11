// The documents your Sylo writes, on the wire and in its tools (client protocol, rules 427 to 446). One desk over the sealed store: it answers a
// device's list, read, delete and keep; it is what `sylo doc` writes through, counting a turn's or a run's few and keeping the documents the work
// wrote until a message of the work carries them as cards; it tells every connection of each change; and it lets a work's unfinished documents
// end with the work.
//
// A document is the person's content: its title, excerpt and body go only to the person's own connections and into their sealed store, and
// what is logged of one is a count, a size and a code, never a word, an id or a title.
import { CommandError } from "@sylo/cli/command";
import type { DocumentEntry, DocumentRemoved, Documents, NewRun, RunView } from "@sylo/cli/context";
import { type ArtifactRef, type ArtifactRefusal, ArtifactRefused, type ArtifactStore } from "@sylo/loop/artifact-store";
import {
  ARTIFACT_READS_PER_MINUTE,
  artifactCursorOf,
  MAX_ARTIFACT_PAGE,
  MAX_ARTIFACTS,
  MAX_MESSAGE_ARTIFACTS,
  MAX_PICTURE_ARTIFACT_BYTES,
  readArtifactCursor,
} from "@sylo/protocol/client/artifacts";
import { TRASH_DAYS } from "@sylo/protocol/client/files";
import type { ArtifactDeleteFrame, ArtifactGetFrame, ArtifactKeepFrame, ArtifactsListFrame, MessageFrame, ServerFrame } from "@sylo/protocol/client/frames";
import type { ArtifactThumbStore } from "./artifact-thumbs.ts";
import { drawId } from "./ids.ts";
import type { ThumbHolder, ThumbPut, ThumbPutRefusal, ThumbRead } from "./library-thumbs.ts";
import { type Log, logEvent } from "./log.ts";
import { Allowance } from "./notes.ts";
import { ArtifactUnreachable, SealedStoreLocked } from "./sealed-store.ts";

type Refusal = "no_keys" | "busy" | "unavailable" | "not_found";

export interface ArtifactDeskHost {
  readonly store: ArtifactStore;
  /** The thumbnails kept beside the documents (rules 1002 to 1009): none in a plaintext Sylo, which keeps none. */
  readonly thumbs?: ArtifactThumbStore;
  readonly now: () => number;
  /** Whether the `core` key is held: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The minute's ops for the person: a delete and a keep take one. */
  readonly ops: Allowance;
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  readonly failed: (error: unknown) => void;
  /** A document was written whole (not left `writing`): a page's picture may be fetched for it. Never waited for. */
  readonly written?: (id: string) => void;
  /** A document is gone (deleted or erased): what is kept beside it goes too. Never waited for. */
  readonly gone?: (id: string) => void;
  /** Words a debug trace may quote went at a command's delete: the traces go too, as they do for a device's delete (rule 649). */
  readonly forget?: () => void;
  readonly cardsAtReady?: () => boolean;
  /** Whether the Drive keeps a Trash here (capability `doc_trash`): a delete is then a move to Trash, and the sweep runs. Absent: it keeps none. */
  readonly keepsTrash?: () => boolean;
  /** Asks for the alarm at `at` (ms): the time a document moved to Trash is due to go. */
  readonly wakeAt?: (at: number) => void;
  /** Whether a connection said `doc_trash`: its delete takes only a document in Trash. */
  readonly speaksTrash?: (socket: WebSocket) => boolean;
  readonly log?: Log;
}

/** What the Files desk reaches of the documents in Trash (capability `doc_trash`): `ArtifactDesk.docTrash`. */
export interface DocTrash {
  /** Whether the documents can be read now (the `core` key is held). */
  readonly ready: () => boolean;
  /** Whether every id is a document where a move to Trash (`into`) or back would take it from: `not_found` when any is no document, or is already where it would go. */
  readonly check: (ids: readonly string[], into: boolean) => Promise<"ok" | "not_found">;
  /** Moves every id to Trash (`into`) or back, all or none, after the same check. */
  readonly move: (ids: readonly string[], into: boolean) => Promise<"ok" | "not_found">;
  /** The documents and pictures in Trash, newest trashed first, at most `limit`. */
  readonly inTrash: (limit: number) => Promise<readonly ArtifactRef[]>;
  /** The bytes of what is in Trash, with no key. */
  readonly held: () => Promise<number>;
  /** Deletes every document in Trash for good, by the clear mark with no key; answers the ids of those it could not delete, which stay in Trash. */
  readonly empty: () => Promise<readonly string[]>;
}

/** How long a document stays in Trash, in ms, as a file does (`TRASH_DAYS`). */
export const DOC_TRASH_MS = TRASH_DAYS * 86_400_000;
/** How many documents due to leave Trash one sweep deletes; the rest wait for the next. */
const TRASH_SWEEP_BATCH = 50;
/** The soonest the sweep asks for the alarm again, in ms: a full batch, or a delete that fails for a document still due, never wakes it in a loop. */
const TRASH_SWEEP_FLOOR_MS = 60_000;

/** The work a document is written in: a turn of the conversation or a background run. */
export interface ArtifactWork {
  /** `turn:<id>` or `run:<id>`: what a message of the work names. */
  readonly key: string;
  readonly runId?: string;
  /** The Hub app whose call started the work, when one did: what it makes is that app's in the Drive's bar (`driveAppOf`), as the files it keeps are. */
  readonly app?: string;
  readonly thread: () => string | undefined;
  /** Whether the work is the person's own (a turn that answers them, or a task it started): only that work reads or revises documents it did not make. */
  readonly owners: () => boolean;
  /**
   * Whether the work may list and read documents it did not make, when that is wider than `owners`: the follow-up of the person's own turn is their own model continuing
   * what they asked, so it reads what they hold, but it revises only what it made. Absent: `owners`.
   */
  readonly reads?: () => boolean;
  /**
   * Whether outside words (a page, a mail, a download, what a program printed) are in view of the work now: required, so every work that writes says. What it
   * writes is marked so in the same step (`ArtifactWords.outside`), and a later work that reads it has read outside content.
   */
  readonly outside: () => boolean;
}

/** How many messages of your Sylo's the desk remembers the place of, to find a task's opener (cards at ready). */
const MAX_SEQS_KEPT = 64;

/** How long a document may stay `writing` with no write, when nothing is writing it (a restart lost the work). */
const STALE_WRITING_MS = 60 * 60_000;

/** The id of a new document: 22 characters of the base64url alphabet, never starting with `-`, as the model names it in `--doc`. */
export function newArtifactId(): string {
  return drawId();
}

// The words of `commandError` for a full Drive (storage-refusal.ts) with a hint for a document; storage-refusal.test.ts pins the first and image-desk.test.ts this.
const FULL = Object.freeze({
  code: "drive_full",
  message: "The person's Drive is full.",
  hint: "Nothing is let go to make room. Tell them to delete something they no longer need in the Drive, or revise a document you wrote.",
});
// The words of `commandError` for a Drive that cannot be reached (storage-refusal.ts), with a hint for a document; storage-refusal.test.ts pins the first.
const UNREACHABLE = Object.freeze({
  code: "unavailable",
  message: "The person's Drive can't be reached right now.",
  hint: "Nothing was made. Tell the person it wasn't made, and try again if they ask.",
});
const REFUSED_WORDS = Object.freeze({
  code: "invalid_flag_value",
  message: "The title or the text can't be kept: the text is Markdown, without control characters, and at most 1 MiB all together.",
  hint: "Write plain Markdown.",
});
const TOO_LARGE = Object.freeze({
  code: "limit_reached",
  message: "A document is at most 1 MiB.",
  hint: "Write a shorter one.",
});
const MOVED = Object.freeze({
  code: "unavailable",
  message: "That document changed while you wrote to it.",
  hint: "Read it again with sylo doc read, then write.",
});
const LOCKED = Object.freeze({
  code: "unavailable",
  message: "Documents can't be written right now.",
  hint: "Tell the person it wasn't made, and try again if they ask.",
});
const KEPT = Object.freeze({
  code: "not_allowed",
  message: "That document is kept by the person.",
  hint: "Write a new document instead, or tell them what you would change.",
});
const NOT_FOUND = Object.freeze({ code: "not_found", message: "No document has that id.", hint: "sylo doc list shows the documents with their ids." });

const BUSY_ELSEWHERE = Object.freeze({
  code: "busy_elsewhere",
  message: "Another task is writing this document.",
  hint: "Pass it on to that task with sylo task steer.",
});

export class ArtifactDesk implements ThumbHolder {
  readonly #host: ArtifactDeskHost;
  readonly #log: Log;
  /** What each connection has read in the minute: lists and reads together. */
  readonly #reads = new WeakMap<WebSocket, Allowance>();
  /** The documents each work wrote that no message carries yet, newest first, as the work last wrote them. */
  readonly #pending = new Map<string, Map<string, ArtifactRef>>();
  /** The documents a work wrote that no message carries, once it ended, until a turn or task that tells how it came out takes them (`carry`). */
  readonly #carried = new Map<string, Map<string, ArtifactRef>>();
  /** The ids of the documents each work made, and of those it left `writing`. */
  readonly #made = new Map<string, Set<string>>();
  readonly #writing = new Map<string, Set<string>>();
  /** The ids of the pictures each work made. */
  readonly #pictures = new Map<string, Set<string>>();
  /** The seq of each message of your Sylo's the desk sent lately, by its `messageId`: the 64 newest, so a task's opener is found (cards at ready). */
  readonly #seqOf = new Map<string, number>();
  /** The seq of the message that opened each task (`run_start`'s `opener`), when it is known. */
  readonly #openers = new Map<string, number>();
  /** How many documents hang under each opener from the moment they were ready. */
  readonly #placedOn = new Map<number, number>();
  /** What each work placed under its opener, as last written: the work's next message carries them again for a client that does not hang by `seq`, and hangs none. */
  readonly #echo = new Map<string, Map<string, ArtifactRef>>();
  /** The page each page job owns (lab): the id it will have and its title. The row is made by the job's first write with words. Dropped when the job ends. */
  readonly #jobPages = new Map<string, { readonly id: string; readonly title: string }>();

  constructor(host: ArtifactDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** A device asks for the library a page at a time (rule 434). */
  async list(socket: WebSocket, frame: ArtifactsListFrame): Promise<void> {
    const refused = this.#refusal(socket, true);
    if (refused !== undefined) {
      this.#host.sendTo(socket, { type: "artifacts_page", requestId: frame.requestId, artifacts: [], code: refused });
      this.#readTold("list", refused);
      this.#askForKeys(refused);
      return;
    }
    let code: Refusal | undefined;
    let answer: ServerFrame | undefined;
    const before = frame.cursor === undefined ? undefined : readArtifactCursor(frame.cursor);
    if (frame.cursor !== undefined && before === undefined) {
      code = "not_found";
    } else {
      try {
        const found = await this.#host.store.list({ limit: MAX_ARTIFACT_PAGE + 1, ...(before === undefined ? {} : { before }) });
        const page = found.slice(0, MAX_ARTIFACT_PAGE);
        const last = page[page.length - 1];
        answer = {
          type: "artifacts_page",
          requestId: frame.requestId,
          artifacts: [...page],
          ...(found.length > MAX_ARTIFACT_PAGE && last !== undefined ? { next: artifactCursorOf(Date.parse(last.changedAt), last.id) } : {}),
        };
      } catch (error) {
        code = this.#codeOf(error);
      }
    }
    this.#host.sendTo(socket, answer ?? { type: "artifacts_page", requestId: frame.requestId, artifacts: [], code: code ?? "unavailable" });
    this.#readTold("list", code);
    this.#askForKeys(code);
  }

  /** A device asks for a document's body (rule 436). */
  async get(socket: WebSocket, frame: ArtifactGetFrame): Promise<void> {
    const refused = this.#refusal(socket, true);
    if (refused !== undefined) {
      this.#host.sendTo(socket, { type: "artifact_body", requestId: frame.requestId, id: frame.id, code: refused });
      this.#readTold("get", refused);
      this.#askForKeys(refused);
      return;
    }
    let code: Refusal | undefined;
    let answer: ServerFrame | undefined;
    try {
      const found = await this.#host.store.get(frame.id);
      if (found === undefined) {
        code = "not_found";
      } else if (found.ref.trashed !== undefined && this.#host.speaksTrash?.(socket) !== true) {
        // A connection that did not say `doc_trash` was told this document is gone when it went to Trash: it reads as gone, not as a body.
        code = "not_found";
        this.#host.sendTo(socket, { type: "artifact_gone", id: frame.id });
      } else if (frame.have === found.ref.version) {
        answer = { type: "artifact_body", requestId: frame.requestId, id: frame.id, version: found.ref.version, unchanged: true };
      } else {
        answer = {
          type: "artifact_body",
          requestId: frame.requestId,
          id: frame.id,
          version: found.ref.version,
          format: found.ref.format,
          text: found.text,
          bytes: found.ref.bytes,
        };
      }
    } catch (error) {
      code = this.#codeOf(error);
    }
    this.#host.sendTo(socket, answer ?? { type: "artifact_body", requestId: frame.requestId, id: frame.id, code: code ?? "unavailable" });
    this.#readTold("get", code, answer?.type === "artifact_body" && answer.bytes !== undefined ? answer.bytes : undefined);
    this.#askForKeys(code);
  }

  /**
   * A device deletes a document for good (rule 439) or keeps it (rule 440), answered on its connection and told to the rest. Where the Drive keeps a Trash, a connection that
   * said `doc_trash` deletes only a document in Trash: one out of it is `invalid` and nothing goes (it moves to Trash first, through `items_trash`).
   */
  async op(socket: WebSocket, frame: ArtifactDeleteFrame | ArtifactKeepFrame): Promise<void> {
    const throughTrash = frame.type === "artifact_delete" && this.#keepsTrash() && this.#host.speaksTrash?.(socket) === true;
    const { code, ref } = await this.#opResult(frame, throughTrash);
    this.#host.sendTo(
      socket,
      code === undefined
        ? { type: "artifact_result", opId: frame.opId, outcome: "done", ...(ref === undefined ? {} : { artifact: ref }) }
        : { type: "artifact_result", opId: frame.opId, outcome: "refused", code },
    );
    this.#log("artifact.op", {
      op: frame.type === "artifact_delete" ? "delete" : "keep",
      outcome: code === undefined ? "done" : "refused",
      ...(code === undefined ? {} : { code }),
    });
    this.#askForKeys(code === "invalid" ? undefined : code);
  }

  async #opResult(
    frame: ArtifactDeleteFrame | ArtifactKeepFrame,
    throughTrash: boolean,
  ): Promise<{ readonly code?: Refusal | "invalid"; readonly ref?: ArtifactRef }> {
    if (!this.#host.ready()) {
      return { code: "no_keys" };
    }
    if (!this.#host.ops.take(this.#host.now())) {
      return { code: "busy" };
    }
    try {
      if (frame.type === "artifact_delete" && throughTrash) {
        const found = (await this.#host.store.refs([frame.id]))[0];
        if (found === undefined) {
          return { code: "not_found" };
        }
        if (found.trashed === undefined) {
          return { code: "invalid" };
        }
      }
      return frame.type === "artifact_delete" ? await this.#delete(frame.id) : await this.#keep(frame.id, frame.kept);
    } catch (error) {
      return { code: this.#codeOf(error) };
    }
  }

  /** Keeps a document's thumbnail beside its body, or says why not (rule 1004); the document's reference then goes to every connection. */
  async putThumb(_socket: WebSocket, put: ThumbPut): Promise<"done" | ThumbPutRefusal> {
    const { thumbs } = this.#host;
    if (thumbs === undefined || !this.#host.ready()) {
      return "no_keys";
    }
    try {
      const kept = await thumbs.put(put.id, { of: put.of, r: put.r, mime: put.mime, w: put.w, h: put.h, bytes: put.bytes });
      if (kept === "stored") {
        const ref = (await this.#host.store.refs([put.id]))[0];
        if (ref !== undefined) {
          this.#remember(ref);
          this.#host.broadcast({ type: "artifact", artifact: ref });
        }
        this.#log("artifact.thumb", { bytes: put.bytes.length });
        return "done";
      }
      if (kept === "full" || kept === "unreachable") {
        // A full Drive, or one that cannot be counted, keeps no new thumbnail; the client's word for "not now" is `busy`.
        return "busy";
      }
      return kept === "same" ? "done" : kept;
    } catch (error) {
      return this.#codeOf(error) === "no_keys" ? "no_keys" : "busy";
    }
  }

  /** A document's thumbnail as kept, even one made of an older version of it (rule 1005). */
  async readThumb(_socket: WebSocket, id: string): Promise<ThumbRead> {
    const { thumbs } = this.#host;
    if (thumbs === undefined) {
      return { code: "none" };
    }
    if (!this.#host.ready()) {
      return { code: "no_keys" };
    }
    try {
      const held = await thumbs.get(id);
      return held === undefined ? { code: "none" } : held;
    } catch (error) {
      return { code: this.#codeOf(error) === "no_keys" ? "no_keys" : "busy" };
    }
  }

  async #delete(id: string): Promise<{ readonly code?: Refusal }> {
    if (!(await this.#host.store.remove(id))) {
      return { code: "not_found" };
    }
    this.#forget(id);
    this.#host.broadcast({ type: "artifact_gone", id });
    return {};
  }

  async #keep(id: string, kept: boolean): Promise<{ readonly code?: Refusal; readonly ref?: ArtifactRef }> {
    // A document in Trash is kept or not as it went in: it is put back first.
    if ((await this.#host.store.refs([id]))[0]?.trashed !== undefined) {
      return { code: "not_found" };
    }
    const ref = await this.#host.store.keep(id, kept);
    if (ref === undefined) {
      return { code: "not_found" };
    }
    this.#remember(ref);
    this.#host.broadcast({ type: "artifact", artifact: ref });
    return { ref };
  }

  /** The documents a work writes, as `sylo doc` reaches them (rules on `sylo doc`). */
  documentsFor(work: ArtifactWork): Documents {
    return {
      ownOnly: () => !this.#mayRead(work),
      list: async (limit) =>
        this.#guard(async () => {
          if (this.#mayRead(work)) {
            return (await this.#host.store.list({ limit: Math.min(MAX_ARTIFACTS, limit * 4) })).filter(isDocument).slice(0, limit).map(entryOf);
          }
          return (await this.#host.store.refs([...(this.#made.get(work.key) ?? [])]))
            .filter((ref) => isDocument(ref) && ref.trashed === undefined)
            .slice(0, limit)
            .map(entryOf);
        }),
      read: async (id) =>
        this.#guard(async () => {
          const found = this.#seen(work, id) ? await this.#host.store.get(id) : undefined;
          return found === undefined || !isDocument(found.ref) || found.ref.trashed !== undefined ? undefined : { entry: entryOf(found.ref), text: found.text };
        }),
      write: async (input) => this.#guard(() => this.#write(work, input)),
      remove: async (ids) => this.#guard(() => this.#removeFor(work, ids)),
    };
  }

  /**
   * `sylo doc delete`: each document the work may revise (the person's own work, or the work that wrote it, as `#revise` reaches) goes to Trash through the step a
   * device's move to Trash takes, or, where the Drive keeps no Trash, is deleted for good through the step a device's delete takes (rule 439). Any other id, a picture's
   * and one already in Trash included, is not found, as one none has.
   */
  async #removeFor(work: ArtifactWork, ids: readonly string[]): Promise<readonly DocumentRemoved[]> {
    const done: DocumentRemoved[] = [];
    const trash = this.#keepsTrash();
    for (const id of ids) {
      const found = work.owners() || this.#madeBy(work, id) ? (await this.#host.store.refs([id]))[0] : undefined;
      done.push(found === undefined || !isDocument(found) || found.trashed !== undefined ? { id, outcome: "not_found" } : await this.#removeOne(found, trash));
    }
    const gone = done.filter((each) => each.outcome !== "not_found").length;
    if (gone > 0) {
      if (!trash) {
        this.#host.forget?.();
      }
      this.#log("artifact.op", { op: trash ? "trash" : "delete", outcome: "done", count: gone });
    }
    return done;
  }

  async #removeOne(found: ArtifactRef, trash: boolean): Promise<DocumentRemoved> {
    if (trash) {
      await this.#moveToTrash(found.id, this.#host.now());
      return { id: found.id, outcome: "trashed", entry: entryOf(found) };
    }
    return (await this.#delete(found.id)).code === undefined
      ? { id: found.id, outcome: "deleted", entry: entryOf(found) }
      : { id: found.id, outcome: "not_found" };
  }

  // --- Trash (capability `doc_trash`): the Files desk's frames and page reach it through `docTrash` ---

  #keepsTrash(): boolean {
    return this.#host.keepsTrash?.() === true;
  }

  /** What the Files desk reaches of the documents in Trash: a move to Trash and a restore by a device, what Trash lists and holds, and emptying it. */
  get docTrash(): DocTrash {
    return {
      ready: () => this.#host.ready(),
      check: async (ids, into) => this.#movable(ids, into),
      move: async (ids, into) => this.#moveAll(ids, into),
      inTrash: async (limit) => this.#host.store.inTrash(limit),
      held: async () => (await this.#host.store.trashHeld()).bytes,
      empty: async () => this.#emptyTrash(),
    };
  }

  /**
   * Moves every one of `ids` to Trash (`into`) or out of it, all or none: each must be a document or picture out of Trash for a move in, and in it for a move out;
   * any other id is `not_found` and nothing changes. Each move is told to every connection as the document with or without `trashed`.
   */
  async #moveAll(ids: readonly string[], into: boolean): Promise<"ok" | "not_found"> {
    if ((await this.#movable(ids, into)) !== "ok") {
      return "not_found";
    }
    const at = this.#host.now();
    for (const id of ids) {
      if (into) {
        await this.#moveToTrash(id, at);
      } else {
        this.#told(await this.#host.store.trash(id, undefined));
      }
    }
    this.#log("artifact.op", { op: into ? "trash" : "restore", outcome: "done", count: ids.length });
    return "ok";
  }

  async #movable(ids: readonly string[], into: boolean): Promise<"ok" | "not_found"> {
    const found = await this.#host.store.refs(ids);
    return found.length !== ids.length || found.some((ref) => (ref.trashed !== undefined) === into) ? "not_found" : "ok";
  }

  // A document moved to Trash leaves what is waiting to hang under a message and what is being written: its cards say it is gone until it is put back.
  async #moveToTrash(id: string, at: number): Promise<void> {
    const ref = await this.#host.store.trash(id, at);
    this.#host.wakeAt?.(at + DOC_TRASH_MS);
    for (const waiting of [...this.#pending.values(), ...this.#echo.values()]) {
      waiting.delete(id);
    }
    for (const writing of this.#writing.values()) {
      writing.delete(id);
    }
    this.#told(ref);
  }

  /** Deletes every document in Trash for good, as a device's delete does each (rule 439), by the clear mark as the sweep does, so it needs no key. */
  async #emptyTrash(): Promise<readonly string[]> {
    return this.#deleteFromTrash(await this.#host.store.trashedBy(this.#host.now(), MAX_ARTIFACTS));
  }

  /**
   * The 30 days, kept with no key, no intent and no session, as the files' are: each document in Trash past its time is deleted for good as a device's delete is, by the
   * clear mark alone. Answers when the next is due, for the alarm; none where the Drive keeps no Trash or none is in it.
   */
  async trashSweep(): Promise<number | undefined> {
    if (!this.#keepsTrash()) {
      return undefined;
    }
    const due = await this.#host.store.trashedBy(this.#host.now() - DOC_TRASH_MS, TRASH_SWEEP_BATCH);
    await this.#deleteFromTrash(due);
    if (due.length > 0) {
      this.#log("artifact.trash_sweep", { count: due.length });
    }
    const { first } = await this.#host.store.trashHeld();
    if (first === undefined) {
      return undefined;
    }
    // A full batch leaves more due now, and a delete that failed leaves one due still: either comes back after the floor, never at once.
    return Math.max(due.length >= TRASH_SWEEP_BATCH ? this.#host.now() : first + DOC_TRASH_MS, this.#host.now() + TRASH_SWEEP_FLOOR_MS);
  }

  /** Deletes each of `ids` as a device's delete does; answers those it could not, which stay. */
  async #deleteFromTrash(ids: readonly string[]): Promise<readonly string[]> {
    const stayed: string[] = [];
    for (const id of ids) {
      const gone = await this.#delete(id).then(
        (done) => done.code === undefined,
        (error: unknown) => {
          this.#host.failed(error);
          return false;
        },
      );
      if (!gone) {
        stayed.push(id);
      }
    }
    if (stayed.length < ids.length) {
      this.#host.forget?.();
    }
    return stayed;
  }

  /**
   * Keeps a picture the work made as a library item (rules 910 and 911): `webp` is the picture as the attachments keep it, held in base64 as the body.
   * Hung under the first message the work commits after this, as a document is. Throws a `CommandError` past the work's few, and the library's caps.
   */
  async addPicture(
    work: ArtifactWork,
    input: { readonly title: string; readonly webp: Uint8Array; readonly width: number; readonly height: number },
  ): Promise<ArtifactRef> {
    return this.#guard(async () => {
      const thread = work.thread();
      const created = await this.#host.store.create({
        id: newArtifactId(),
        title: input.title,
        text: toBase64(input.webp),
        state: "ready",
        picture: { width: input.width, height: input.height },
        outside: work.outside(),
        now: this.#host.now(),
        ...(work.app === undefined ? {} : { app: work.app }),
        ...(work.runId === undefined ? {} : { runId: work.runId }),
        ...(thread === undefined ? {} : { thread }),
      });
      this.#pictures.set(work.key, (this.#pictures.get(work.key) ?? new Set<string>()).add(created.id));
      const ref = await this.#placeEarly(work, created, true);
      this.#track(work.key, ref);
      this.#host.broadcast({ type: "artifact", artifact: ref });
      this.#log("artifact.written", { bytes: ref.bytes, version: ref.version, created: true, writing: false, picture: true });
      return ref;
    });
  }

  /**
   * Whether the Library has room for `pictures` more, each at the most a picture takes, checked before one is made so that nothing is paid for and then
   * refused: a `CommandError` ("The person's Drive is full.") when it has not. Takes the key as a write does.
   */
  async libraryRoom(pictures: number): Promise<void> {
    return this.#guard(async () => {
      if (!(await this.#host.store.room(pictures * MAX_PICTURE_ARTIFACT_BYTES, pictures))) {
        throw new ArtifactRefused("full");
      }
    });
  }

  /** A work has no few of pictures; the account's ceiling bounds the money. Kept for the picture desk's call until it drops it. */
  pictureRoom(_work: ArtifactWork, _pending = 0): void {}

  /**
   * The bytes of a picture of the library, for a picture to change; undefined for none, or for a document. Another work's are the person's, as a document's
   * are: only `shared`, the person's own conversation, reads them; any other work reads only the pictures it made.
   */
  async pictureBytes(work: ArtifactWork, id: string, shared: boolean): Promise<Uint8Array | undefined> {
    return this.#guard(async () => {
      const seen = (shared && this.#seen(work, id)) || (this.#pictures.get(work.key)?.has(id) ?? false);
      const found = seen ? await this.#host.store.get(id) : undefined;
      return found === undefined || found.ref.kind !== "picture" ? undefined : fromBase64(found.text);
    });
  }

  /** Whether the work lists and reads the person's other documents: `reads`, else `owners`. */
  #mayRead(work: ArtifactWork): boolean {
    return work.reads?.() ?? work.owners();
  }

  // Another work's documents are the person's: a task that reads none of their sensitive facts (rule 372) reads none of what they hold either.
  #seen(work: ArtifactWork, id: string): boolean {
    return this.#mayRead(work) || this.#madeBy(work, id);
  }

  /** Whether the work made the document or picture `id`. */
  #madeBy(work: ArtifactWork, id: string): boolean {
    return (this.#made.get(work.key)?.has(id) ?? false) || (this.#pictures.get(work.key)?.has(id) ?? false);
  }

  async #write(work: ArtifactWork, input: Parameters<Documents["write"]>[0]): Promise<{ readonly entry: DocumentEntry; readonly created: boolean }> {
    const state = input.more ? "writing" : "ready";
    const id = input.id ?? (await this.#jobPage(work, input)) ?? (await this.#sameTitle(work, input));
    // a page job's reserved id has no row until its first write with words: that write makes it, with that id
    const reserved = id !== undefined && this.#jobPages.get(work.key)?.id === id && (await this.#host.store.refs([id])).length === 0 ? id : undefined;
    const created = id === undefined || reserved !== undefined;
    const written = created ? await this.#create(work, input, state, reserved) : await this.#revise(work, id, input, state);
    const ref = await this.#placeEarly(work, written, created);
    this.#track(work.key, ref);
    this.#host.broadcast({ type: "artifact", artifact: ref });
    this.#log("artifact.written", { bytes: ref.bytes, version: ref.version, created, writing: ref.state === "writing" });
    if (ref.state === "ready") {
      this.#host.written?.(ref.id);
    }
    return { entry: entryOf(ref), created };
  }

  /**
   * Lab's page job (`sylo task start --page`): the page the job owns while it is still being written, which a new page write in the job revises whatever its title,
   * so the job has one page and one card. A web page write or a page already finished is its own.
   */
  async #jobPage(work: ArtifactWork, input: Parameters<Documents["write"]>[0]): Promise<string | undefined> {
    const job = this.#jobPages.get(work.key);
    if (job === undefined || input.byTitle !== true || input.id !== undefined || input.html === true) {
      return undefined;
    }
    const found = (await this.#host.store.refs([job.id]))[0];
    return found === undefined || (isDocument(found) && !found.kept && found.trashed === undefined && found.state === "writing") ? job.id : undefined;
  }

  /**
   * Starts a task (lab's page job when it is one: `sylo task start --page`, a browser task never): the run is told the page it owns (`NewRun.pageId`: its start frame
   * names it, and its instructions, never its brief, which the person reads), and once the task has started that page is made (`pageJobStarted`). Any other start,
   * and every start where cards at ready is off, goes through `start` as it was.
   */
  async startingJob(run: NewRun, start: (run: NewRun) => Promise<RunView>, thread: string | undefined): Promise<RunView> {
    const id = run.page === true && run.browser !== true ? this.reservePage() : undefined;
    if (id === undefined) {
      // only a page job's branch below names a page: whatever a caller put on the run is not read
      const { pageId: _unnamed, ...plain } = run;
      return start(plain);
    }
    const { pageId: _unsaid, ...flags } = run;
    const view = await start({ ...flags, pageId: id });
    this.pageJobStarted({ runId: view.id, title: view.title, thread }, id);
    return view;
  }

  /** A page job's id its page will have, drawn before the job starts so the job's brief can name it. */
  reservePage(): string {
    return newArtifactId();
  }

  /** The id of the page a going job owns (the one `run_start` named), or undefined for a job with none. */
  pageOf(runId: string): string | undefined {
    return this.#jobPages.get(`run:${runId}`)?.id;
  }

  /** The title of the page a going job owns: the document's own once the job has written it, the job's title before; undefined for a job with no page. */
  async pageTitle(runId: string): Promise<string | undefined> {
    const job = this.#jobPages.get(`run:${runId}`);
    if (job === undefined) {
      return undefined;
    }
    try {
      const found = (await this.#host.store.refs([job.id]))[0];
      return found !== undefined && isDocument(found) && found.title !== "" ? found.title : job.title;
    } catch {
      return job.title;
    }
  }

  /**
   * The sync's frames for a page job that is going (lab): a device that syncs mid-run holds no reference to a page no message carries (a sync carries a message's
   * references only), so each going job's page, as the store has it now, is sent again for the task's chip to draw (the client protocol, rules 172 and 444). Nothing
   * for a job that ended, a page a message already carries, or where there is no page job: every sync is as it was.
   */
  async jobPageFrames(): Promise<ServerFrame[]> {
    if (this.#jobPages.size === 0 || !this.#host.ready()) {
      return [];
    }
    try {
      const jobs = [...this.#jobPages.values()];
      const found = await this.#host.store.refs(jobs.map((job) => job.id));
      return found.filter((ref) => isDocument(ref) && ref.seq === undefined).map((ref) => ({ type: "artifact", artifact: ref }) as const);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return [];
    }
  }

  /**
   * A page job started: the id its page will have is claimed for the job, and nothing else: no row, no frame, no card. The job's first write with words makes
   * the page under that id, so a client never draws a document that does not exist. The claim is taken before the first await, so no write of the job's can make another.
   */
  pageJobStarted(job: { readonly runId: string; readonly title: string; readonly thread?: string | undefined }, id: string): void {
    const key = `run:${job.runId}`;
    if (this.#jobPages.has(key)) {
      return;
    }
    this.#jobPages.set(key, { id, title: job.title });
    const own = this.#made.get(key) ?? new Set<string>();
    own.add(id);
    this.#made.set(key, own);
  }

  /** Lab's page writes: the document this work already made with the new one's title and kind, which the write then revises (one title, one page in a work). */
  async #sameTitle(work: ArtifactWork, input: Parameters<Documents["write"]>[0]): Promise<string | undefined> {
    const title = input.title;
    if (input.byTitle !== true || input.id !== undefined || title === undefined) {
      return undefined;
    }
    const format = input.html === true ? "html" : "md";
    const found = (await this.#host.store.refs([...(this.#made.get(work.key) ?? [])])).find(
      (ref) => isDocument(ref) && !ref.kept && ref.trashed === undefined && ref.title === title && ref.format === format,
    );
    return found?.id;
  }

  async #create(work: ArtifactWork, input: Parameters<Documents["write"]>[0], state: "writing" | "ready", id?: string): Promise<ArtifactRef> {
    if (input.text.trim() === "") {
      throw new ArtifactRefused("invalid");
    }
    const made = this.#made.get(work.key) ?? new Set<string>();
    const thread = work.thread();
    const ref = await this.#host.store.create({
      id: id ?? newArtifactId(),
      title: input.title ?? (id === undefined ? "" : (this.#jobPages.get(work.key)?.title ?? "")),
      text: input.text,
      state,
      outside: work.outside(),
      now: this.#host.now(),
      ...(input.html === true ? { html: true as const } : {}),
      ...(work.app === undefined ? {} : { app: work.app }),
      ...(work.runId === undefined ? {} : { runId: work.runId }),
      ...(thread === undefined ? {} : { thread }),
    });
    made.add(ref.id);
    this.#made.set(work.key, made);
    return ref;
  }

  /** The key of another work that is going and owns the document `id` (its page job's page, or one it is still writing); undefined when none does. */
  #goingOwner(work: ArtifactWork, id: string): string | undefined {
    for (const [key, job] of this.#jobPages) {
      if (key !== work.key && job.id === id) {
        return key;
      }
    }
    for (const [key, writing] of this.#writing) {
      if (key !== work.key && writing.has(id)) {
        return key;
      }
    }
    return undefined;
  }

  async #revise(work: ArtifactWork, id: string, input: Parameters<Documents["write"]>[0], state: "writing" | "ready"): Promise<ArtifactRef> {
    // Revising is narrower than reading: only the person's own work, or what this work made (`ArtifactWork.reads`). A document in Trash is one none of them sees.
    const found = work.owners() || this.#madeBy(work, id) ? await this.#host.store.get(id) : undefined;
    if (found === undefined || !isDocument(found.ref) || found.ref.trashed !== undefined) {
      throw new CommandError(NOT_FOUND);
    }
    // A document the person kept is theirs: a write that names it replaces its whole text, and nothing here asks first.
    if (found.ref.kept) {
      throw new CommandError(KEPT);
    }
    const owner = this.#goingOwner(work, id);
    if (owner !== undefined) {
      throw new CommandError({
        ...BUSY_ELSEWHERE,
        hint: `Task ${owner.slice(4, 12)} is writing it: sylo task steer --id ${owner.slice(4, 12)} --text ... passes it on.`,
      });
    }
    const text = input.append ? appended(found.text, input.text) : input.text;
    if (state === "ready" && text.trim() === "") {
      throw new ArtifactRefused("invalid");
    }
    const ref = await this.#host.store.revise(
      id,
      { ...(input.title === undefined ? {} : { title: input.title }), text, state, ...(work.outside() ? { outside: true } : {}) },
      found.ref.version,
      this.#host.now(),
    );
    if (ref === undefined) {
      throw new CommandError(NOT_FOUND);
    }
    return ref;
  }

  /**
   * Cards at ready (lab): a document of a task that is ready hangs under the task's opener at once, so its card shows while the task goes on. It acts only
   * where the host says so, for a ready document no message carries, new or still waiting in this work's own, when the opener is known and has room.
   * The claim is taken before the first await, so no message of the work's can take the document in between. Returns the reference to tell: with the
   * opener's `seq` once placed, as written otherwise.
   */
  async #placeEarly(work: ArtifactWork, ref: ArtifactRef, created: boolean): Promise<ArtifactRef> {
    const opener = this.#openers.get(work.key);
    const waiting = this.#pending.get(work.key);
    if (
      ref.state !== "ready" ||
      ref.seq !== undefined ||
      opener === undefined ||
      !(created || waiting?.has(ref.id) === true) ||
      (this.#placedOn.get(opener) ?? 0) >= MAX_MESSAGE_ARTIFACTS
    ) {
      return ref;
    }
    const placedBefore = this.#placedOn.get(opener) ?? 0;
    waiting?.delete(ref.id);
    this.#placedOn.delete(opener);
    this.#placedOn.set(opener, placedBefore + 1);
    for (const old of [...this.#placedOn.keys()].slice(0, Math.max(0, this.#placedOn.size - MAX_SEQS_KEPT))) {
      this.#placedOn.delete(old);
    }
    let placed: ArtifactRef | undefined;
    try {
      placed = (await this.#host.store.attach([ref.id], opener))[0];
    } catch (error) {
      this.#host.failed(error);
    }
    if (placed === undefined) {
      // A reply already hung it, or the store would not: told as written (and, unplaced, tracked as any write is).
      this.#placedOn.set(opener, Math.max(0, (this.#placedOn.get(opener) ?? 1) - 1));
      return ref;
    }
    const echo = this.#echo.get(work.key) ?? new Map<string, ArtifactRef>();
    echo.set(placed.id, placed);
    this.#echo.set(work.key, echo);
    this.#log("artifact.attached", { count: 1 });
    return placed;
  }

  // What the work wrote, as the work last wrote it: a document no message carries yet waits to be carried, and one left `writing` ends with the work.
  #track(key: string, ref: ArtifactRef): void {
    for (const [other, waiting] of this.#pending) {
      if (other !== key) {
        waiting.delete(ref.id);
      }
    }
    if (ref.seq !== undefined) {
      this.#pending.get(key)?.delete(ref.id);
      const echo = this.#echo.get(key);
      if (echo?.has(ref.id) === true) {
        echo.set(ref.id, ref);
      }
    }
    if (ref.seq === undefined) {
      const waiting = this.#pending.get(key) ?? new Map<string, ArtifactRef>();
      waiting.delete(ref.id);
      waiting.set(ref.id, ref);
      this.#pending.set(key, waiting);
    }
    const writing = this.#writing.get(key) ?? new Set<string>();
    if (ref.state === "writing") {
      writing.add(ref.id);
    } else {
      writing.delete(ref.id);
    }
    this.#writing.set(key, writing);
  }

  #remember(ref: ArtifactRef): void {
    for (const waiting of [...this.#pending.values(), ...this.#echo.values()]) {
      if (waiting.has(ref.id)) {
        waiting.set(ref.id, ref);
      }
    }
  }

  #forget(id: string): void {
    this.#host.gone?.(id);
    for (const waiting of [...this.#pending.values(), ...this.#echo.values()]) {
      waiting.delete(id);
    }
    for (const writing of this.#writing.values()) {
      writing.delete(id);
    }
  }

  /**
   * A frame as it goes out. A message of your Sylo's from a turn or a run that wrote documents carries them as cards (rule 432): the first four the
   * work has not hung under a message, now hung under this one, and saved so a replay finds them. Any other frame is as it was.
   */
  cardsFor(frame: ServerFrame): ServerFrame {
    this.#learnOpener(frame);
    if (frame.type !== "message" || frame.from !== "sylo") {
      return frame;
    }
    const key = workKeyOf(frame);
    const waiting = key === undefined ? undefined : this.#pending.get(key);
    const echo = key === undefined ? undefined : this.#echo.get(key);
    if (key === undefined || ((waiting === undefined || waiting.size === 0) && (echo === undefined || echo.size === 0))) {
      return frame;
    }
    // What the work placed under its opener comes again, keeping that `seq` and hung nowhere, for a client that draws a card under the message that carries it;
    // the first four it wrote that no message carries follow, newest write first, and the rest wait for the next message (rule 432).
    const again = [...(echo?.values() ?? [])].slice(0, MAX_MESSAGE_ARTIFACTS);
    this.#echo.delete(key);
    const taken = waiting === undefined ? [] : [...waiting.values()].slice(0, MAX_MESSAGE_ARTIFACTS - again.length).reverse();
    for (const ref of taken) {
      waiting?.delete(ref.id);
    }
    if (waiting?.size === 0) {
      this.#pending.delete(key);
    }
    const hung = taken.map((ref) => ({ ...ref, seq: frame.seq }));
    if (hung.length > 0) {
      this.#host.store
        .attach(
          hung.map((ref) => ref.id),
          frame.seq,
        )
        .then(() => this.#log("artifact.attached", { count: hung.length }))
        .catch((error: unknown) => this.#host.failed(error));
    }
    const cards = [...again, ...hung];
    return cards.length === 0 ? frame : ({ ...frame, artifacts: cards } satisfies MessageFrame);
  }

  /** Remembers where each message of your Sylo's sits, and which message opened each task as it starts. */
  #learnOpener(frame: ServerFrame): void {
    const syloSaid = frame.type === "message" && frame.from === "sylo";
    if (!syloSaid && frame.type !== "run_start") {
      return;
    }
    if (syloSaid) {
      this.#seqOf.delete(frame.messageId);
      this.#seqOf.set(frame.messageId, frame.seq);
      for (const old of [...this.#seqOf.keys()].slice(0, Math.max(0, this.#seqOf.size - MAX_SEQS_KEPT))) {
        this.#seqOf.delete(old);
      }
    } else if (frame.type === "run_start" && frame.opener !== undefined) {
      const seq = this.#seqOf.get(frame.opener);
      if (seq !== undefined) {
        this.#openers.set(`run:${frame.runId}`, seq);
      }
    }
  }

  /** The replay's messages with the cards they carry now (rule 432): a message with none is as it was, and a store that can't be read leaves them off. */
  async hydrate(frames: readonly ServerFrame[]): Promise<ServerFrame[]> {
    const seqs = frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame.seq] : []));
    if (seqs.length === 0 || !this.#host.ready()) {
      return [...frames];
    }
    let found: ReadonlyMap<number, readonly ArtifactRef[]>;
    try {
      found = await this.#host.store.forMessages(seqs);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return [...frames];
    }
    return frames.map((frame) => {
      if (frame.type !== "message" || frame.from !== "sylo") {
        return frame;
      }
      const cards = found.get(frame.seq);
      return cards === undefined ? frame : { ...frame, artifacts: [...cards] };
    });
  }

  /**
   * The work ended: what it left `writing` failed, however the work ended (rule 431): a document is `writing` only until the write without `more` that finishes it,
   * so one still `writing` is a page whose later pieces never arrived, and it is never shown as finished. Queued, never waited for. `reported`: a task
   * whose result goes to the conversation (the commands spec, rule 82) wrote no message to hang its documents under, and a turn's released command may
   * be told after it, so those no message carries wait for the work that tells the result (`carry`), the newest few.
   */
  workEnded(key: string, reported = false): void {
    const writing = this.#writing.get(key);
    const waiting = this.#pending.get(key);
    if (reported && waiting !== undefined && waiting.size > 0) {
      this.#carried.set(key, waiting);
      for (const old of [...this.#carried.keys()].slice(0, Math.max(0, this.#carried.size - MAX_CARRIED_WORKS))) {
        this.#carried.delete(old);
      }
    }
    this.#pending.delete(key);
    this.#made.delete(key);
    this.#writing.delete(key);
    this.#pictures.delete(key);
    this.#echo.delete(key);
    this.#openers.delete(key);
    this.#jobPages.delete(key);
    if (writing !== undefined && writing.size > 0) {
      this.#queue(async () => {
        for (const id of writing) {
          const ref = (await this.#host.store.refs([id]))[0];
          if (ref !== undefined && ref.state === "writing") {
            this.#told(await this.#host.store.revise(id, { state: "failed" }, ref.version, this.#host.now()));
          }
        }
      });
    }
  }

  /**
   * The work `to` tells how the work `from` came out: a turn a task's result, or a turn or task a command another turn released. What `from` wrote that
   * no message carries now hangs under `to`'s reply (rule 432), kept from before `from` ended and written since. Anything later comes with the next telling.
   */
  carry(from: string, to: string): void {
    const held = [...(this.#carried.get(from) ?? []), ...(this.#pending.get(from) ?? [])];
    this.#carried.delete(from);
    this.#pending.delete(from);
    if (held.length === 0) {
      return;
    }
    const waiting = this.#pending.get(to) ?? new Map<string, ArtifactRef>();
    for (const [id, ref] of held) {
      waiting.set(id, ref);
    }
    this.#pending.set(to, waiting);
  }

  /** Keys came: a document left `writing` by work a restart lost fails (rule 431). Queued, never waited for. */
  keysCame(): void {
    this.#queue(async () => {
      const { store } = this.#host;
      const now = this.#host.now();
      const live = new Set([...this.#writing.values()].flatMap((ids) => [...ids]));
      for (const ref of await store.writingSince(now - STALE_WRITING_MS, MAX_ARTIFACTS)) {
        if (!live.has(ref.id)) {
          this.#told(await store.revise(ref.id, { state: "failed" }, ref.version, now));
        }
      }
    });
  }

  /** The cards hung under these messages now, for a page of messages (rule 435). */
  async cardsOf(seqs: readonly number[]): Promise<ReadonlyMap<number, readonly ArtifactRef[]>> {
    return seqs.length === 0 || !this.#host.ready() ? new Map() : this.#host.store.forMessages(seqs);
  }

  /** Erasing a side thread took these documents with it (rule 443). */
  erased(ids: readonly string[]): void {
    for (const id of ids) {
      this.#forget(id);
      this.#host.broadcast({ type: "artifact_gone", id });
    }
  }

  // Checks in rule 441's order: no keys, then the connection's minute.
  #refusal(socket: WebSocket, reads: boolean): Refusal | undefined {
    if (!this.#host.ready()) {
      return "no_keys";
    }
    if (reads) {
      let allowance = this.#reads.get(socket);
      if (allowance === undefined) {
        allowance = new Allowance(ARTIFACT_READS_PER_MINUTE);
        this.#reads.set(socket, allowance);
      }
      if (!allowance.take(this.#host.now())) {
        return "busy";
      }
    }
    return undefined;
  }

  #codeOf(error: unknown): Refusal {
    if (error instanceof SealedStoreLocked) {
      return "no_keys";
    }
    this.#host.failed(error);
    return "unavailable";
  }

  #askForKeys(code: Refusal | undefined): void {
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  #readTold(op: "list" | "get", code: Refusal | undefined, bytes?: number): void {
    this.#log("artifact.read", {
      op,
      outcome: code === undefined ? "answered" : "refused",
      ...(code === undefined ? {} : { code }),
      ...(bytes === undefined ? {} : { bytes }),
    });
  }

  // A change the desk made on its own, told to every connection.
  #told(ref: ArtifactRef | undefined): void {
    if (ref !== undefined) {
      this.#host.broadcast({ type: "artifact", artifact: ref });
    }
  }

  // Runs a piece of upkeep in the background: a stale write or a locked store is no news, anything else is reported.
  #queue(run: () => Promise<void>): void {
    run().catch((error: unknown) => {
      if (!(error instanceof ArtifactRefused) && !(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    });
  }

  // What a tool call does with what the store throws: a command error in fixed words, never a word of a document.
  async #guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ArtifactUnreachable) {
        // The Drive could not be counted: not full, so it does not say so (storage-refusal.ts words, with a hint for a document).
        this.#log("artifact.refused", { code: "unavailable" });
        throw new CommandError(UNREACHABLE, { cause: error });
      }
      if (error instanceof ArtifactRefused) {
        this.#log("artifact.refused", { code: error.code });
        throw new CommandError(REFUSALS[error.code], { cause: error });
      }
      if (error instanceof SealedStoreLocked) {
        throw new CommandError(LOCKED, { cause: error });
      }
      throw error;
    }
  }
}

const REFUSALS = {
  full: FULL,
  too_large: TOO_LARGE,
  stale: MOVED,
  not_found: NOT_FOUND,
  invalid: REFUSED_WORDS,
} as const satisfies Record<ArtifactRefusal, ConstructorParameters<typeof CommandError>[0]>;

/** How many ended tasks' documents wait for the turn that tells their results. */
const MAX_CARRIED_WORKS = 12;

/** The key a message of your Sylo's names its work by: `turn:<id>` or `run:<id>`, as the desk keeps a work's documents. */
function workKeyOf(frame: MessageFrame): string | undefined {
  if (frame.from !== "sylo") {
    return undefined;
  }
  // A task's message names the turn that started it too (client protocol, rule 172): its documents are the task's, not the turn's.
  if (frame.runId !== undefined) {
    return `run:${frame.runId}`;
  }
  return frame.turn === undefined ? undefined : `turn:${frame.turn}`;
}

/** The text of a document with a piece added: a line feed between them when the document does not end in one. */
export function appended(held: string, piece: string): string {
  return held === "" || held.endsWith("\n") || piece.startsWith("\n") ? `${held}${piece}` : `${held}\n${piece}`;
}

function isDocument(ref: ArtifactRef): boolean {
  return ref.kind === "document";
}

// Slices of a multiple of 3 bytes encode to base64 with no padding between them, so the pieces join into one string.
const BASE64_SLICE = 0x6000;

function toBase64(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let at = 0; at < bytes.length; at += BASE64_SLICE) {
    pieces.push(btoa(String.fromCharCode(...bytes.subarray(at, at + BASE64_SLICE))));
  }
  return pieces.join("");
}

function fromBase64(text: string): Uint8Array | undefined {
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function entryOf(ref: ArtifactRef): DocumentEntry {
  return { id: ref.id, title: ref.title, version: ref.version, state: ref.state, bytes: ref.bytes, changedAt: Date.parse(ref.changedAt) };
}
