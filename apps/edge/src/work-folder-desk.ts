// The edge's rules for a chat's work folder (docs/architecture/work-folder.md): who may keep a file, who may read one, and when files go. The folder itself
// (`packages/loop/src/work-folder.ts`) keeps whatever it is told; every rule about what may be kept lives here, and `sylo.ts` only wires it.
//
// Lab accounts only. Anything the person's Vault, Personal Info or mail answered is never kept, work that read any of it keeps no file (the files it wrote
// before are dropped when it settles), a file is unreadable once a fact it may hold turned sensitive, and whatever is read back marks the reader as having
// read outside content, whatever the file held.

import { CommandError } from "@sylo/cli/command";
import type { WholeResult } from "@sylo/cli/command-line";
import { decodeRunCheckpoint } from "@sylo/loop/checkpoint";
import { runCheckpointKey } from "@sylo/loop/runs";
import type { CheckpointStore } from "@sylo/loop/store";
import { isFileId, renderTranscript, taskFileId, WorkFolder } from "@sylo/loop/work-folder";
import { readsPrivate } from "./history-guard.ts";

/** What the desk asks of the object it serves. Everything here is read at the moment of use, never captured. */
/** A run's messages, as the loop hands them. */
type Messages = Parameters<typeof renderTranscript>[0];

export interface WorkFolderHost {
  readonly checkpoints: CheckpointStore;
  readonly now: () => number;
  /** Whether the mode in effect keeps its work (lab). Nothing is kept, or read, anywhere else. */
  readonly keepsWork: () => boolean;
  /** Whether the work `id` (a turn or a run) read the person's private information, or was shown some. */
  readonly sensitiveWork: (id: string) => boolean;
  /** The seq at or below which a message may hold a fact that turned sensitive after it was written. */
  readonly historyFloor: () => number;
  /** The work `reader` was handed what the work `writer` kept. */
  readonly handedBack: (reader: string, writer: string) => void;
  /** The thread a run works in (undefined for the main thread), or undefined when no such run is known. Read from the run's record, so it holds after the run ended. */
  readonly threadOfRun: (runId: string) => Promise<{ readonly thread: string | undefined } | undefined>;
  /** The thread of a run that is still going, or undefined when it is not (a running task's steps are read from its checkpoint, which an ended one no longer has). */
  readonly liveRun: (runId: string) => { readonly thread: string | undefined } | undefined;
  /** Runs `work` apart from the call that began it, reporting what it throws. */
  readonly later: (work: Promise<unknown>) => void;
}

/** Whose reading and in which thread: the work that reads or keeps, as the context of its commands knows it. */
export interface Reader {
  readonly work: string;
  /** The thread the work is in, read when it is needed (a turn's thread can change what is asked, a run's is fixed). */
  readonly thread: () => string | undefined;
  /** Marks the reader as having read outside content. */
  readonly outsideRead?: () => void;
  /** Lab (`crossTalks`): a task's transcript is read from the chat the task works in, whichever chat or task the reader is. */
  readonly crossTalk?: boolean;
}

function notKept(): CommandError {
  return new CommandError({ code: "not_allowed", message: "That work isn't kept: it read their private information." });
}

export class WorkFolderDesk {
  readonly #host: WorkFolderHost;
  readonly #folder: WorkFolder;
  /** The thread each work that kept a file kept it in, until it settles: a settled work is dropped from the thread it kept in. */
  readonly #kept = new Map<string, string | undefined>();

  constructor(host: WorkFolderHost) {
    this.#host = host;
    this.#folder = new WorkFolder(host.checkpoints, { now: host.now, newId: () => crypto.randomUUID() });
  }

  /** The `keep` hook of the commands a work runs. Answers the id a result is kept under, or undefined when it is not kept (and then it is limited as it always was). */
  keepFor(reader: Pick<Reader, "work" | "thread">): (whole: WholeResult) => Promise<string | undefined> {
    return async (whole) => {
      // Lab only; the private reads never; a skill's instructions are not work (they read again from the skill); and nothing at all from work that
      // read some private information, or was shown some, however it came by it.
      if (!this.#host.keepsWork() || readsPrivate(whole) || whole.namespace === "skill" || this.#host.sensitiveWork(reader.work)) {
        return undefined;
      }
      const thread = reader.thread();
      const id = await this.#folder.keep(thread, reader.work, whole.text, "result", {
        floorAt: this.#host.historyFloor(),
        since: this.#folder.forgotten(thread),
      });
      if (id !== undefined) {
        this.#kept.set(reader.work, thread);
      }
      return id;
    };
  }

  /**
   * `sylo task read` for a work: a task's id, or `work/<id>` for a result. Only this thread's files, and a task still going is read from its checkpoint.
   * Whatever it hands back marks the reader as having read outside content.
   */
  readFor(reader: Reader): (id: string, signal: AbortSignal) => Promise<{ readonly text: string }> {
    return async (id, signal) => {
      if (!this.#host.keepsWork()) {
        throw missing();
      }
      const thread = await this.#threadOf(reader, id);
      const text = await this.#readIn(reader.work, thread, id);
      signal.throwIfAborted();
      reader.outsideRead?.();
      return { text };
    };
  }

  /** The chat a task's transcript is kept in: the reader's own, or, where chats and tasks reach each other, the task's. */
  async #threadOf(reader: Reader, id: string): Promise<string | undefined> {
    if (reader.crossTalk !== true || id.startsWith("work/")) {
      return reader.thread();
    }
    const run = await this.#host.threadOfRun(id);
    return run === undefined ? reader.thread() : run.thread;
  }

  /** Whether a task of this thread has a transcript to read: kept, or going. For the `Its whole work` line of a peek. */
  async has(thread: string | undefined, runId: string): Promise<boolean> {
    if (!this.#host.keepsWork() || this.#host.sensitiveWork(runId)) {
      return false;
    }
    if (this.#host.liveRun(runId) !== undefined) {
      return this.#host.liveRun(runId)?.thread === thread;
    }
    return (await this.#folder.read(thread, taskFileId(runId))) !== undefined;
  }

  /**
   * A run ended: its messages become a transcript in the run's thread, unless its work read private information, in which case nothing is kept and the files it wrote
   * go. Called with the run's messages just before it is told it ended; the work happens apart from that call.
   */
  runEnded(runId: string, messages: Messages): void {
    if (!this.#host.keepsWork()) {
      return;
    }
    this.#host.later(this.#keepTranscript(runId, messages));
  }

  /** A turn or a run ended: the files it wrote go when it read private information after writing them. */
  settled(work: string): void {
    if (!this.#kept.has(work)) {
      return;
    }
    const thread = this.#kept.get(work);
    this.#kept.delete(work);
    if (this.#host.keepsWork() && this.#host.sensitiveWork(work)) {
      this.#host.later(this.#folder.dropWork(thread, work));
    }
  }

  /** A thread was erased: nothing it kept stays. */
  forget(thread: string): Promise<void> {
    return this.#folder.forget(thread);
  }

  /** A message was deleted: the files of its run, and every file written at or after it in its thread, go. */
  forgetMessage(thread: string | undefined, at: number, run: string | undefined): Promise<void> {
    return this.#folder.forgetFrom(thread, at, run);
  }

  async #keepTranscript(runId: string, messages: Messages): Promise<void> {
    const run = await this.#host.threadOfRun(runId);
    if (run === undefined) {
      return;
    }
    if (this.#host.sensitiveWork(runId)) {
      await this.#folder.dropWork(run.thread, runId);
      return;
    }
    const text = renderTranscript(messages);
    if (text === "") {
      return;
    }
    await this.#folder.keep(run.thread, runId, text, "task", {
      id: taskFileId(runId),
      floorAt: this.#host.historyFloor(),
      since: this.#folder.forgotten(run.thread),
    });
  }

  async #readIn(reader: string, thread: string | undefined, id: string): Promise<string> {
    const named = id.startsWith("work/") ? id.slice("work/".length) : taskFileId(id);
    if (!isFileId(named)) {
      throw missing();
    }
    const file = await this.#folder.read(thread, named);
    if (file !== undefined) {
      // The work that wrote it read something private since, or the floor moved past it: a fact it holds may have turned sensitive.
      if (this.#host.sensitiveWork(file.work) || (file.floorAt !== undefined && this.#host.historyFloor() > file.floorAt)) {
        throw notKept();
      }
      this.#host.handedBack(reader, file.work);
      return file.text;
    }
    if (id.startsWith("work/")) {
      throw missing();
    }
    const text = await this.#running(thread, id);
    this.#host.handedBack(reader, id);
    return text;
  }

  /** The steps so far of a task of this thread that is still going, as its checkpoint holds them. */
  async #running(thread: string | undefined, runId: string): Promise<string> {
    const live = this.#host.liveRun(runId);
    if (live === undefined || live.thread !== thread) {
      throw missing();
    }
    if (this.#host.sensitiveWork(runId)) {
      throw notKept();
    }
    const bytes = await this.#host.checkpoints.get(runCheckpointKey(runId));
    const checkpoint = bytes === undefined ? undefined : decodeRunCheckpoint(bytes);
    const messages = checkpoint?.run?.messages ?? [];
    if (messages.length === 0) {
      throw missing();
    }
    return renderTranscript(messages);
  }
}

function missing(): CommandError {
  return new CommandError({ code: "not_found", message: "No such work in this chat's work.", hint: "sylo task peek lists the tasks." });
}
