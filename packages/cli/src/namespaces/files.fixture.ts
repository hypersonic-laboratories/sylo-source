// An in-memory `Files` for command tests, and a session that carries it: what a host's files store does, without a device or a backend.
import type { FileEntry, FileSave, FileSaved, Files, SyloContext } from "../context.ts";
import { ManualsRead } from "../run.ts";
import { type FakeContextOptions, fakeContext } from "../testing.ts";
import { executeTool } from "../tool.ts";
import { COMMAND_LINE, NOW } from "./session.fixture.ts";

// biome-ignore lint/security/noSecrets: example file ids, not secrets
export const FILE_ID = "fAbCdEfGhIjKlMnOpQrStU";
// biome-ignore lint/security/noSecrets: example file ids, not secrets
export const OTHER_ID = "fZyXwVuTsRqPoNmLkJiHgF";

export function entry(extra: Partial<FileEntry> = {}): FileEntry {
  return {
    id: FILE_ID,
    name: "2025 return.pdf",
    media: "application/pdf",
    size: 1_258_291,
    sha256: Uint8Array.from({ length: 32 }, (_, index) => index * 8),
    path: "Taxes/2025",
    source: { kind: "download", origin: "https://example.com/returns?x=1" },
    at: Date.UTC(2026, 9, 22, 9, 14),
    waiting: false,
    words: true,
    ...extra,
  };
}

/** The entry in `path`, or in none. */
export function placed(each: FileEntry, path: string | undefined): FileEntry {
  const { path: _was, ...rest } = each;
  return path === undefined ? rest : { ...rest, path };
}

export interface FakeFiles extends Files {
  readonly saved: FileSave[];
  readonly listed: { query?: string; path?: string; limit: number }[];
  readonly moved: { id: string; change: { name?: string; path?: string } }[];
  /** The ids each trash was asked for. */
  readonly trashed: (readonly string[])[];
  /** Every read: where it began and the most it was asked for. */
  readonly reads: { id: string; from: number; max: number }[];
}

export interface FakeFilesOptions {
  readonly held?: readonly FileEntry[];
  /** The words of each file by id. */
  readonly words?: Readonly<Record<string, string>>;
  /** The work opens every file the person keeps, as their own live turn does; absent, it opens only some, as a task does. */
  readonly reachesAll?: boolean;
  /** Refuses every save for this reason. */
  readonly refuse?: Extract<FileSaved, { ok: false }>["why"];
  /** The Drive keeps no Trash: a trash deletes for good, as a host without folders does. */
  readonly noTrash?: boolean;
}

export function fakeFiles(options: FakeFilesOptions = {}): FakeFiles {
  const held = new Map((options.held ?? [entry()]).map((each) => [each.id, each]));
  let made = 0;
  const files: FakeFiles = {
    ...(options.reachesAll === undefined ? {} : { reachesAll: options.reachesAll }),
    saved: [],
    listed: [],
    moved: [],
    trashed: [],
    reads: [],
    list: async (query) => {
      files.listed.push({ ...query });
      const needle = query.query?.toLowerCase();
      return [...held.values()]
        .filter((each) => query.path === undefined || each.path === query.path || (each.path ?? "").startsWith(`${query.path}/`))
        .filter((each) => needle === undefined || `${each.name} ${each.path ?? ""} ${JSON.stringify(each.source)}`.toLowerCase().includes(needle))
        .sort((a, b) => b.at - a.at)
        .slice(0, query.limit);
    },
    info: async (id) => held.get(id),
    read: async (id, from, max) => {
      files.reads.push({ id, from, max });
      const words = options.words?.[id];
      return words === undefined ? undefined : { text: [...words].slice(from, from + max).join(""), total: [...words].length };
    },
    save: async (file) => {
      if (options.refuse !== undefined) {
        return { ok: false, why: options.refuse };
      }
      files.saved.push(file);
      made += 1;
      const kept = placed(
        entry({
          id: `fSaved${String(made).padStart(16, "0")}`,
          at: NOW,
          name: file.name,
          media: file.media,
          size: file.bytes.length,
          source: file.source,
          words: file.words !== undefined,
        }),
        file.path,
      );
      held.set(kept.id, kept);
      return { ok: true, entry: kept };
    },
    open: async () => undefined,
    byDigest: async () => undefined,
    room: async () => "ok",
    move: async (id, change) => {
      files.moved.push({ id, change: { ...change } });
      const found = held.get(id);
      if (found === undefined) {
        return undefined;
      }
      const path = change.path === undefined ? found.path : change.path || undefined;
      const next = placed({ ...found, name: change.name ?? found.name }, path);
      held.set(id, next);
      return next;
    },
    trash: async (ids) => {
      files.trashed.push([...ids]);
      return ids.map((id) => {
        const found = held.get(id);
        if (found === undefined) {
          return { id, outcome: "not_found" as const };
        }
        if (found.waiting) {
          return { id, outcome: "waiting" as const, entry: found };
        }
        held.delete(id);
        return { id, outcome: options.noTrash === true ? ("deleted" as const) : ("trashed" as const), entry: found };
      });
    },
  };
  return files;
}

export interface FilesSession {
  run(command: string): Promise<string>;
  readonly ctx: SyloContext;
}

/** One run of the whole catalogue against the fake context with `files` set, as the model would drive it. */
export function filesSession(files: Files | undefined, options: FakeContextOptions = {}): FilesSession {
  const fake = fakeContext({ now: NOW, ...options });
  const ctx: SyloContext = { ...fake.ctx, ...(files === undefined ? {} : { files }) };
  const manuals = new ManualsRead();
  const signal = new AbortController().signal;
  return { ctx, run: async (command) => (await executeTool(COMMAND_LINE, { command }, { manuals, ctx, signal, onInternalError: () => undefined })).text };
}
