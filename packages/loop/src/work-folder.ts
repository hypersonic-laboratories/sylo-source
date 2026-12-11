// A chat's work folder (docs/architecture/work-folder.md): what the work did, kept whole where the model can read it again. A command result that is
// too long to show is kept here before it is cut, and a task's transcript is kept when it ends, so a cut is never a loss: the model reads the head
// and a path (`sylo task read --id work/<id>`), and a turn reports a task's work from the record instead of from memory.
//
// One folder per thread, in the sealed checkpoint store: an index (`folderKey`) and one body per file (`bodyKey`). Nothing here reads a file but
// `read`, and nothing decides what may be kept: the desk that wires it (`apps/edge/src/work-folder-desk.ts`) holds every rule about who may.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { CheckpointStore } from "./store.ts";

/** What a file is: one command result kept whole, or a task's transcript. */
export type FolderKind = "result" | "task";

/** The most characters of one file; a longer text is cut, with a line saying so. */
export const MAX_FILE_CHARS = 400_000;
/** The most files, and the most characters in all, of one thread; the oldest go first. */
export const MAX_FILES = 200;
export const MAX_FOLDER_CHARS = 4_000_000;

/** The line a file cut at `MAX_FILE_CHARS` ends with. */
export const FILE_CUT_LINE = "[cut: the rest of this was too long to keep]";

/** One file of the folder, as the index holds it: never its text. */
export interface FolderFile {
  readonly id: string;
  readonly kind: FolderKind;
  /** The turn or run whose work wrote it. */
  readonly work: string;
  /** Its characters (code points), as the text a reader pages through counts them. */
  readonly chars: number;
  /** Milliseconds since the Unix epoch it was written. */
  readonly time: number;
  /** The history floor when it was written: a floor that moved since means a fact it holds may have turned sensitive. */
  readonly floorAt?: number;
  readonly title?: string;
}

/** A file as `read` answers it. */
export interface KeptFile {
  readonly text: string;
  readonly work: string;
  readonly kind: FolderKind;
  readonly time: number;
  readonly floorAt?: number;
}

export interface KeepOptions {
  /** The id to write under, replacing the file there: a task's transcript is `taskFileId(runId)`. Drawn at random when absent. */
  readonly id?: string;
  readonly floorAt?: number;
  readonly title?: string;
  /** `forgotten` as it was before the work began: if the thread was forgotten since, its text is of messages that are gone, so nothing is written. */
  readonly since?: number;
}

export interface WorkFolderOptions {
  readonly now: () => number;
  /** A random id (a UUID): a result's id is made from it, redrawn when the thread already holds it. */
  readonly newId: () => string;
}

const RESULT_ID = /^w[a-z0-9]{9}$/u;
const TASK_ID = /^task-[A-Za-z0-9_-]{1,64}$/u;

/** Whether `id` is an id this folder writes: a result's (`w` and nine characters) or a task's transcript (`task-<run>`). */
export function isFileId(id: string): boolean {
  return RESULT_ID.test(id) || TASK_ID.test(id);
}

/** The id a task's transcript is kept under. */
export function taskFileId(runId: string): string {
  return `task-${runId}`;
}

/** The id of a result: `w` and nine characters of a random id (a UUID's hex digits). */
export function resultId(random: string): string {
  return `w${random
    .replaceAll("-", "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/gu, "0")
    .padEnd(9, "0")
    .slice(0, 9)}`;
}

/** Where a thread's index is kept; `undefined` is the main thread. */
export function folderKey(thread: string | undefined): string {
  return thread === undefined ? "folder:main" : `folder/${thread}`;
}

function bodyKey(thread: string | undefined, id: string): string {
  return `${folderKey(thread)}/${id}`;
}

/** A thread's work folder, sealed in the checkpoint store. */
export class WorkFolder {
  readonly #store: CheckpointStore;
  readonly #now: () => number;
  readonly #draw: () => string;
  /** Every change of a folder reads its index, changes it and writes it back, one at a time. */
  #changes: Promise<unknown> = Promise.resolve();
  /** How many times each thread's folder was forgotten, in this object's life. Only ever grows, and never reaches the store. */
  readonly #forgotten = new Map<string, number>();

  constructor(store: CheckpointStore, options: WorkFolderOptions) {
    this.#store = store;
    this.#now = options.now;
    this.#draw = () => resultId(options.newId());
  }

  /** Where the thread's folder stands in its forgetting; a piece of work takes it before it begins and hands it back to `keep` as `since`. */
  forgotten(thread: string | undefined): number {
    return this.#forgotten.get(folderKey(thread)) ?? 0;
  }

  /** The files of a thread, oldest first. */
  async list(thread: string | undefined): Promise<readonly FolderFile[]> {
    return await this.#index(thread);
  }

  /** Keeps `text` whole as a file of the thread and answers its id; undefined when the thread was forgotten since `options.since`. */
  keep(thread: string | undefined, work: string, text: string, kind: FolderKind, options: KeepOptions = {}): Promise<string | undefined> {
    return this.#change(async () => {
      if (options.since !== undefined && this.forgotten(thread) !== options.since) {
        return undefined;
      }
      const held = await this.#index(thread);
      const id = options.id ?? this.#fresh(held);
      if (!isFileId(id)) {
        return undefined;
      }
      const body = bounded(text);
      const file: FolderFile = {
        id,
        kind,
        work,
        chars: Array.from(body).length,
        time: this.#now(),
        ...(options.floorAt === undefined ? {} : { floorAt: options.floorAt }),
        ...(options.title === undefined ? {} : { title: options.title }),
      };
      await this.#store.put(bodyKey(thread, id), new TextEncoder().encode(body));
      const files = [...held.filter((each) => each.id !== id), file];
      const evicted = evict(files);
      await this.#write(thread, evicted.kept);
      await this.#deleteBodies(
        thread,
        evicted.gone.filter((gone) => gone.id !== id),
      );
      return id;
    });
  }

  /** The file `id` of the thread, or undefined when there is none (another thread's id is none here). */
  async read(thread: string | undefined, id: string): Promise<KeptFile | undefined> {
    if (!isFileId(id)) {
      return undefined;
    }
    const file = (await this.#index(thread)).find((each) => each.id === id);
    if (file === undefined) {
      return undefined;
    }
    const bytes = await this.#store.get(bodyKey(thread, id));
    if (bytes === undefined) {
      return undefined;
    }
    return {
      text: new TextDecoder().decode(bytes),
      work: file.work,
      kind: file.kind,
      time: file.time,
      ...(file.floorAt === undefined ? {} : { floorAt: file.floorAt }),
    };
  }

  /** Drops every file the work `work` wrote: it read something private, so what it kept must not stay. */
  dropWork(thread: string | undefined, work: string): Promise<void> {
    return this.#drop(thread, (file) => file.work === work);
  }

  /**
   * A message was deleted: the files of its run go, and so does every file written at or after `time` in the thread, since only work after a message
   * can quote it. Conservative on purpose.
   */
  forgetFrom(thread: string | undefined, time: number, run?: string): Promise<void> {
    this.#forgotten.set(folderKey(thread), this.forgotten(thread) + 1);
    return this.#drop(thread, (file) => file.time >= time || (run !== undefined && file.work === run));
  }

  /** Forgets everything a thread kept: its messages went. */
  forget(thread: string | undefined): Promise<void> {
    // Counted at once, not in line: a keep still waiting finds the count moved.
    this.#forgotten.set(folderKey(thread), this.forgotten(thread) + 1);
    return this.#drop(thread, () => true);
  }

  #drop(thread: string | undefined, gone: (file: FolderFile) => boolean): Promise<void> {
    return this.#change(async () => {
      const held = await this.#index(thread);
      const dropped = held.filter(gone);
      if (dropped.length === 0) {
        return;
      }
      const kept = held.filter((file) => !gone(file));
      if (kept.length === 0) {
        await this.#store.delete(folderKey(thread));
      } else {
        await this.#write(thread, kept);
      }
      await this.#deleteBodies(thread, dropped);
    });
  }

  async #deleteBodies(thread: string | undefined, files: readonly FolderFile[]): Promise<void> {
    for (const file of files) {
      await this.#store.delete(bodyKey(thread, file.id));
    }
  }

  #fresh(held: readonly FolderFile[]): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = this.#draw();
      if (!held.some((each) => each.id === id)) {
        return id;
      }
    }
    return this.#draw();
  }

  async #index(thread: string | undefined): Promise<readonly FolderFile[]> {
    const bytes = await this.#store.get(folderKey(thread));
    return bytes === undefined ? [] : decodeIndex(bytes);
  }

  #write(thread: string | undefined, files: readonly FolderFile[]): Promise<void> {
    return this.#store.put(folderKey(thread), new TextEncoder().encode(JSON.stringify(files)));
  }

  #change<T>(change: () => Promise<T>): Promise<T> {
    const done = this.#changes.then(change, change);
    this.#changes = done.catch(() => undefined);
    return done;
  }
}

/** `text` within `MAX_FILE_CHARS`, never cutting a character in half; a cut text ends with `FILE_CUT_LINE`. */
function bounded(text: string): string {
  if (text.length <= MAX_FILE_CHARS) {
    return text;
  }
  const points = Array.from(text);
  return points.length <= MAX_FILE_CHARS ? text : `${points.slice(0, MAX_FILE_CHARS).join("")}\n${FILE_CUT_LINE}`;
}

/** The files that stay under the caps, oldest first out, and those that go. The newest file always stays. */
function evict(files: readonly FolderFile[]): { readonly kept: FolderFile[]; readonly gone: FolderFile[] } {
  let first = 0;
  let chars = files.reduce((total, file) => total + file.chars, 0);
  while (first < files.length - 1 && (files.length - first > MAX_FILES || chars > MAX_FOLDER_CHARS)) {
    chars -= files[first]?.chars ?? 0;
    first += 1;
  }
  return { kept: files.slice(first), gone: files.slice(0, first) };
}

function decodeIndex(bytes: Uint8Array): readonly FolderFile[] {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return Array.isArray(parsed) ? parsed.filter(isFile) : [];
  } catch {
    return [];
  }
}

function isFile(value: unknown): value is FolderFile {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { id, kind, work, chars, time, floorAt, title } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    isFileId(id) &&
    (kind === "result" || kind === "task") &&
    typeof work === "string" &&
    typeof chars === "number" &&
    typeof time === "number" &&
    (floorAt === undefined || typeof floorAt === "number") &&
    (title === undefined || typeof title === "string")
  );
}

/**
 * A task's messages as plain text for its transcript: the brief, then each step with the model's own words whole, each `sylo` line it ran, and each result
 * as the run held it (a result cut by `fitContext` reads cut, with the path to its rest). Pictures are named, not kept.
 */
export function renderTranscript(messages: readonly AgentMessage[]): string {
  const lines: string[] = [];
  let steps = 0;
  for (const message of messages) {
    if (message.role === "user") {
      lines.push(steps === 0 ? "Brief:" : "The person added:", textOfParts(message.content), "");
    } else if (message.role === "assistant") {
      steps += 1;
      lines.push(`Step ${steps}`, ...stepLines(message.content), "");
    } else if (message.role === "toolResult") {
      lines.push("Result:", textOfParts(message.content), "");
    }
  }
  return lines.join("\n").trimEnd();
}

/** What the model wrote in a step: its words, and each command it ran. */
function stepLines(content: readonly { readonly type: string; readonly text?: string; readonly name?: string; readonly arguments?: unknown }[]): string[] {
  return content.flatMap((part) => {
    if (part.type === "text") {
      return (part.text ?? "").trim() === "" ? [] : [part.text ?? ""];
    }
    if (part.type !== "toolCall") {
      return [];
    }
    const command: unknown = typeof part.arguments === "object" && part.arguments !== null ? Reflect.get(part.arguments, "command") : undefined;
    return [typeof command === "string" ? `$ ${command}` : `$ ${part.name ?? "command"}`];
  });
}

function textOfParts(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
  if (typeof content === "string") {
    return content;
  }
  return content.map((part) => (part.type === "text" ? (part.text ?? "") : "[a picture]")).join("\n");
}
