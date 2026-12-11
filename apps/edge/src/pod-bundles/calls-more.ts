// What an app may do beyond its own rows and the metered services (spec addenda D and E): start a background task, post to the chat, read and write the person's journal, read their
// Mepedia pages, and use their Drive within the folders they picked. Each is its own capability that `AppCalls` checks first; here each takes one of the app's day caps, shapes
// its words, and reaches a desk that already exists (the person's tasks, the transcript, the journal, the page store, the Files). Results go to the app alone; a log line carries ids and counts.
import type { AppWriteResult, FileEntry, Files, JournalLine } from "@sylo/cli/context";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { isFilePath } from "@sylo/protocol/client/files";
import { appWords } from "@sylo/protocol/client/work-source";
import { maskAppText } from "../hub-apps/ai.ts";
import type { HubAppCaps } from "../hub-apps/caps.ts";
import { SyloError } from "../hub-apps/sandbox.ts";
import { MEDIA_CAPS } from "./calls-media.ts";

const MAX_BRIEF = 4000;
const MAX_TITLE = 60;
const MAX_POST = 600;
const MAX_LINE = 400;
const MAX_HITS = 50;
const DEFAULT_HITS = 20;
const MAX_ARTICLE = 24_000;
const MAX_WORDS = 20_000;
const MAX_BYTES_IN_FRAME = 150 * 1024;
const MAX_DAYS = 92;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const ADDRESS = /^[a-z]+\/[a-z0-9_-]{1,80}$/u;
const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const DAY_MS = 86_400_000;
const SAVE_REFUSED = {
  too_big: "too_large",
  task_cap: "drive_full",
  full: "drive_full",
  waiting_full: "drive_full",
  unavailable: "unavailable",
  no_files: "unavailable",
} as const;

/** How a task an app started stands, without a word of what it did. */
export interface AppTaskState {
  readonly state: "running" | "waiting" | "done" | "failed" | "stopped";
  readonly title: string;
  readonly percent?: number;
  readonly endedAt?: number;
}

/** The person's tasks as an app reaches them: started as work of the app (limited as work from outside), and read only for the tasks that app started. */
export interface AppTasks {
  start(app: string, title: string, brief: string, signal: AbortSignal): Promise<string>;
  status(app: string, id: string): Promise<AppTaskState | undefined>;
}

export interface AppChat {
  /** One message of your Sylo in the main thread that carries `words`, which already name the app. */
  post(words: string): Promise<boolean>;
}

export interface AppJournal {
  list(range: { readonly from: string; readonly to: string; readonly limit: number }, signal: AbortSignal): Promise<readonly JournalLine[]>;
  write(record: string, words: { readonly ask: string; readonly done: string }, signal: AbortSignal): Promise<AppWriteResult>;
}

export interface AppPage {
  readonly address: string;
  readonly title: string;
  readonly at: number;
  readonly article?: string;
}

export interface AppMepedia {
  list(limit: number): Promise<readonly AppPage[]>;
  get(address: string): Promise<AppPage | undefined>;
}

/** The person's Drive as a pod app reaches it: the Files of a work that sees all they keep (never an app's own files) and saves as real Drive files under the app's record. */
export interface AppDrive {
  files(record: string): Files;
}

export interface MoreHost {
  readonly tasks: AppTasks | undefined;
  readonly chat: AppChat | undefined;
  readonly journal: AppJournal | undefined;
  readonly mepedia: AppMepedia | undefined;
  readonly drive: AppDrive | undefined;
  readonly limits: HubAppCaps;
  readonly now: () => number;
  /** The folders the person limited `capability` to for the app; undefined for the whole Drive. */
  readonly folders: (app: string, capability: "drive.read" | "drive.write") => readonly string[] | undefined;
}

export interface MoreWho {
  readonly app: string;
  readonly record: string;
  readonly title: string;
  readonly signal: AbortSignal;
}

type Handler = (who: MoreWho, args: Record<string, unknown>) => Promise<unknown>;

function text(value: unknown, max: number, optional = false): string {
  if (value === undefined && optional) {
    return "";
  }
  if (typeof value !== "string" || value.length > max) {
    throw new SyloError("invalid");
  }
  const clean = appWords(value).trim();
  if (clean === "" && !optional) {
    throw new SyloError("invalid");
  }
  return clean;
}

function hits(value: unknown): number {
  if (value === undefined) {
    return DEFAULT_HITS;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new SyloError("invalid");
  }
  return Math.min(value, MAX_HITS);
}

/** Whether `path` is `folder` or under it. */
const under = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

/** Whether a file in `path` (none for the Drive's top) is inside the folders a grant names: the whole Drive when it names none. */
export function inScope(path: string | undefined, scope: readonly string[] | undefined): boolean {
  return scope === undefined || (path !== undefined && path !== "" && scope.some((folder) => under(path, folder)));
}

const shown = (entry: FileEntry) => ({
  id: entry.id,
  name: entry.name,
  type: entry.media,
  size: entry.size,
  at: entry.at,
  ...(entry.path === undefined || entry.path === "" ? {} : { path: entry.path }),
});

type Take = (who: MoreWho, kind: "posts" | "drive" | "reads") => void;
type Need = <T>(desk: T | undefined) => T;

function takes(host: MoreHost): Take {
  return (who, kind) => {
    if (!host.limits.takeMedia(who.record, kind, MEDIA_CAPS[kind])) {
      throw new SyloError("rate_limited", Math.max(1, Math.ceil((DAY_MS - (host.now() % DAY_MS)) / 1000)));
    }
  };
}

/** A folder path an app named, held to the folders its grant names; undefined when the app named none. */
function folderArg(value: unknown, scope: readonly string[] | undefined): string | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  // The same grammar the Drive's own folders have: no `..`, empty name or trailing slash can pass the prefix test below.
  if (typeof value !== "string" || !isFilePath(value)) {
    throw new SyloError("invalid");
  }
  if (!inScope(value, scope)) {
    throw new SyloError("not_found");
  }
  return value;
}

/** The entry of `id` when it is in the folders `scope` names; nothing else is told apart from a file that is not there. */
async function entryIn(files: Files, id: unknown, scope: readonly string[] | undefined): Promise<FileEntry> {
  if (typeof id !== "string") {
    throw new SyloError("invalid");
  }
  const entry = await files.info(id);
  if (entry === undefined || !inScope(entry.path, scope)) {
    throw new SyloError("not_found");
  }
  return entry;
}

async function listIn(
  files: Files,
  scope: readonly string[] | undefined,
  query: string | undefined,
  asked: string | undefined,
  limit: number,
): Promise<FileEntry[]> {
  const find = (path: string | undefined) => ({ ...(query === undefined ? {} : { query }), ...(path === undefined ? {} : { path }), limit });
  if (scope === undefined) {
    return [...(await files.list(find(asked)))];
  }
  const found = new Map<string, FileEntry>();
  for (const folder of asked === undefined ? scope : [asked]) {
    for (const entry of await files.list(find(folder))) {
      if (inScope(entry.path, scope)) {
        found.set(entry.id, entry);
      }
    }
  }
  return [...found.values()].sort((a, b) => b.at - a.at).slice(0, limit);
}

/** The handlers of `sylo.task`, `task.status`, `chat.post`, `journal.*`, `mepedia.*` and `drive.*`. */
export function moreHandlers(host: MoreHost): Readonly<Record<string, Handler>> {
  const need = <T>(desk: T | undefined): T => {
    if (desk === undefined) {
      throw new SyloError("unavailable");
    }
    return desk;
  };
  const taken = takes(host);

  const handlers: Record<string, Handler> = {
    "sylo.task": async (who, args) => {
      const tasks = need(host.tasks);
      const brief = maskAppText(text(args.brief, MAX_BRIEF));
      const title = text(args.title, MAX_TITLE, true) || who.title.slice(0, MAX_TITLE);
      if (!host.limits.startTask(who.app)) {
        throw new SyloError("rate_limited", Math.max(1, Math.ceil((DAY_MS - (host.now() % DAY_MS)) / 1000)));
      }
      return { id: await tasks.start(who.app, title, brief, who.signal) };
    },
    "task.status": async (who, args) => {
      const id = args.id;
      if (typeof id !== "string" || !TASK_ID.test(id)) {
        throw new SyloError("invalid");
      }
      const state = await need(host.tasks).status(who.app, id);
      if (state === undefined) {
        throw new SyloError("not_found");
      }
      return state;
    },
    "chat.post": async (who, args) => {
      const chat = need(host.chat);
      const words = maskAppText(text(args.text, MAX_POST));
      taken(who, "posts");
      if (!(await chat.post(`${who.title} (app): ${words}`))) {
        host.limits.giveMedia(who.record, "posts");
        throw new SyloError("unavailable");
      }
      return { posted: true };
    },
    "journal.list": async (who, args) => {
      const { from, to } = args;
      if (typeof from !== "string" || typeof to !== "string" || !DAY.test(from) || !DAY.test(to) || from > to) {
        throw new SyloError("invalid");
      }
      if ((Date.parse(to) - Date.parse(from)) / DAY_MS > MAX_DAYS) {
        throw new SyloError("invalid");
      }
      const desk = need(host.journal);
      taken(who, "reads");
      const found = await desk.list({ from, to, limit: hits(args.limit) }, who.signal);
      return {
        items: found.map((item) => ({
          id: item.id,
          day: item.day,
          at: item.at,
          from: item.app,
          ...(item.label === undefined ? {} : { label: item.label }),
          ask: item.ask,
          ...(item.done === undefined ? {} : { done: item.done }),
          state: item.state,
        })),
      };
    },
    "journal.write": async (who, args) => {
      const desk = need(host.journal);
      const words = { ask: maskAppText(text(args.ask, MAX_LINE)), done: maskAppText(text(args.done, MAX_LINE)) };
      if (!host.limits.takeWrite(who.record, "journal")) {
        throw new SyloError("rate_limited", 3600);
      }
      const done = await desk.write(who.record, words, who.signal);
      if (done === "done" || done === "present") {
        return { written: done === "done" };
      }
      host.limits.giveWrite(who.record, "journal");
      if (done === "full") {
        throw new SyloError("drive_full");
      }
      throw new SyloError(done === "refused" ? "content_refused" : "unavailable");
    },
    "mepedia.list": async (who, args) => {
      const desk = need(host.mepedia);
      taken(who, "reads");
      return { pages: (await desk.list(hits(args.limit))).map((page) => ({ address: page.address, title: page.title, at: page.at })) };
    },
    "mepedia.get": async (who, args) => {
      const address = args.address;
      if (typeof address !== "string" || !ADDRESS.test(address)) {
        throw new SyloError("invalid");
      }
      const desk = need(host.mepedia);
      taken(who, "reads");
      const page = await desk.get(address);
      if (page === undefined) {
        throw new SyloError("not_found");
      }
      return { address: page.address, title: page.title, at: page.at, article: (page.article ?? "").slice(0, MAX_ARTICLE) };
    },
  };
  return { ...handlers, ...driveHandlers(host, need, taken) };
}

/** Where a write goes: the folder named, which a folder grant requires (the Drive's top is the whole-Drive grant's alone). */
function writeFolder(value: unknown, scope: readonly string[] | undefined): string | undefined {
  const path = folderArg(value, scope);
  if (path === undefined && scope !== undefined) {
    throw new SyloError("not_found");
  }
  return path;
}

function driveHandlers(host: MoreHost, need: Need, taken: Take): Readonly<Record<string, Handler>> {
  const reach = (who: MoreWho, capability: "drive.read" | "drive.write"): { readonly files: Files; readonly scope: readonly string[] | undefined } => ({
    files: need(host.drive).files(who.record),
    scope: host.folders(who.app, capability),
  });

  const list = async (who: MoreWho, args: Record<string, unknown>, query: string | undefined, path: unknown): Promise<unknown> => {
    const { files, scope } = reach(who, "drive.read");
    const asked = folderArg(path, scope);
    taken(who, "drive");
    return { files: (await listIn(files, scope, query, asked, hits(args.limit))).map(shown) };
  };

  const readBytes = async (files: Files, entry: FileEntry): Promise<unknown> => {
    if (entry.size > MAX_BYTES_IN_FRAME) {
      throw new SyloError("too_large");
    }
    const opened = await files.open(entry.id);
    if (opened === undefined) {
      throw new SyloError("not_found");
    }
    return { ...shown(entry), data: encodeBase64url(opened.bytes) };
  };

  const count = (value: unknown, otherwise: number, most: number): number =>
    typeof value === "number" && Number.isInteger(value) && value >= 1 ? Math.min(value, most) : otherwise;

  return {
    "drive.list": (who, args) => list(who, args, args.query === undefined ? undefined : text(args.query, 200), args.path),
    "drive.search": (who, args) => list(who, args, text(args.q, 200), undefined),
    "drive.read": async (who, args) => {
      const { files, scope } = reach(who, "drive.read");
      const entry = await entryIn(files, args.id, scope);
      taken(who, "drive");
      if (args.bytes === true) {
        return readBytes(files, entry);
      }
      const from = typeof args.from === "number" && Number.isInteger(args.from) && args.from >= 0 ? args.from : 0;
      const words = await files.read(entry.id, from, count(args.max, MAX_WORDS, MAX_WORDS));
      return { ...shown(entry), text: words?.text ?? "", total: words?.total ?? 0 };
    },
    "drive.write": async (who, args) => {
      const { files, scope } = reach(who, "drive.write");
      const bytes = typeof args.data === "string" ? decodeBase64url(args.data) : undefined;
      if (bytes === undefined || (args.type !== undefined && typeof args.type !== "string")) {
        throw new SyloError("invalid");
      }
      const path = writeFolder(args.path, scope);
      const name = text(args.name, 255);
      taken(who, "drive");
      const media = typeof args.type === "string" && args.type !== "" ? args.type.slice(0, 100) : "application/octet-stream";
      const saved = await files.save({ bytes, name, media, source: { kind: "output" }, ...(path === undefined ? {} : { path }) });
      if (saved.ok) {
        return { id: saved.entry.id };
      }
      host.limits.giveMedia(who.record, "drive");
      throw new SyloError(SAVE_REFUSED[saved.why]);
    },
    "drive.mkdir": async (who, args) => {
      const { scope } = reach(who, "drive.write");
      const path = folderArg(args.path, scope);
      if (path === undefined) {
        throw new SyloError("invalid");
      }
      // A folder in the Drive is the path of the files in it: there is nothing to make before the first one, so this only says the app may write there.
      return { path };
    },
    "drive.move": async (who, args) => {
      const { files, scope } = reach(who, "drive.write");
      const entry = await entryIn(files, args.id, scope);
      const name = args.name === undefined ? undefined : text(args.name, 255);
      const to = args.path === undefined ? undefined : writeFolder(args.path, scope);
      if (name === undefined && args.path === undefined) {
        throw new SyloError("invalid");
      }
      taken(who, "drive");
      // The top of the Drive is a folder only for a whole-Drive grant; `folderArg` has refused any path a folder grant does not reach.
      const moved = await files.move(entry.id, { ...(name === undefined ? {} : { name }), ...(args.path === undefined ? {} : { path: to ?? "" }) });
      if (moved === undefined) {
        throw new SyloError("not_found");
      }
      return shown(moved);
    },
  };
}
