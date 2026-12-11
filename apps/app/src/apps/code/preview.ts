/**
 * The file or folder a tapped link opens, as one piece of state: nothing, on its way (how many parts of how many), failed (in words), ready (a file, held for a
 * viewer), or a folder's listing. It fetches through the source Remote reads (./files.ts) and hands the bytes to the chat's own viewers (FileHost.tsx). One at a
 * time: opening another, or closing, drops what was on its way and lets the held copy go. A link to a folder, or to a path with no extension, is asked for as a folder
 * first and as a file when the host says it is none; a path with an extension, as a file first and as a folder when the host says it is none.
 */
import { t } from "@lingui/core/macro";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { hold } from "./file-source";
import { canTryAgain, type Fetched, fetchFile, fetchFolder, fileWords, folderWords, hasExtension, isPicture, mimeOf, resolveCodePath } from "./files";
import type { Held } from "./held";
import type { Session } from "./model";
import type { FilePart, Found, ListedEntry, Listing } from "./source";
import { useCode } from "./store";

/** Where a file or a folder was opened from, to be shown again when it is closed: the folder's path, and the folders above it the person came through. */
export interface Return {
  readonly path: string;
  readonly back: readonly string[];
}

export type Opened =
  | { readonly phase: "idle" }
  | {
      readonly phase: "loading";
      readonly id: number;
      readonly name: string;
      readonly got: number;
      readonly parts: number;
      /** Present when this is a folder's listing that is on its way. */
      readonly folder?: Return;
      /** Present when this file was opened from a folder's listing. */
      readonly from?: Return;
    }
  | {
      readonly phase: "failed";
      readonly id: number;
      readonly name: string;
      readonly words: string;
      readonly again: boolean;
      readonly folder?: Return;
      readonly from?: Return;
    }
  | {
      readonly phase: "ready";
      readonly id: number;
      readonly name: string;
      readonly mime: string;
      readonly size: number;
      readonly held: Held;
      readonly picture: boolean;
      /** The folder the file lies in (`~/` or absolute), which a relative link inside it is read from. */
      readonly folder: string;
      readonly from?: Return;
    }
  | {
      /** A folder's listing, as the host gave it: folders first. `back` is the folders above it the person came through, nearest last. */
      readonly phase: "folder";
      readonly id: number;
      readonly path: string;
      readonly name: string;
      readonly entries: readonly ListedEntry[];
      readonly more: number;
      readonly truncated: boolean;
      readonly back: readonly string[];
    };

export interface PreviewDeps {
  /** Part `part` of `path` of `session`, or undefined when Remote has no source to ask. */
  readonly file: (session: Session, path: string, part: number) => Promise<FilePart>;
  /** The whole file in one ask (the data plane's `remote_blob`), or undefined when this session is not on that path. */
  readonly whole?: (
    session: Session,
    path: string,
    progress: (bytes: number, of: number | undefined) => void,
    signal?: AbortSignal,
  ) => Promise<Fetched> | undefined;
  /** The entries of the folder at `path` of `session`, or why not. */
  readonly listing: (session: Session, path: string) => Promise<Listing>;
  /** The files a bare name is under the folders of `session`, newest first, or why not. Absent: the host is not asked, and a link says what it always said. */
  readonly find?: (session: Session, name: string) => Promise<Found>;
  readonly hold: (bytes: Uint8Array, name: string, mime: string) => Promise<Held>;
  /** What the person calls the Mac the session is on. */
  readonly host: (session: Session) => string;
}

export interface PreviewState {
  readonly opened: Opened;
  /**
   * Opens the file a link names (the path as it was written) among the folders `session` works in. A relative path is read from `from`, the folder of the
   * file the link is in, and from the session's folder when there is none (a link in the reply).
   */
  open(session: Session, raw: string, from?: string, options?: { readonly folder?: boolean; readonly hints?: readonly string[]; readonly find?: string }): void;
  /** Opens an entry of the folder that is shown: a folder in place (the folder it was in is one step back), a file as any file. */
  enter(session: Session, entry: ListedEntry): void;
  /** One step back: to the folder above, or from a file opened out of a folder to that folder; closes when there is none. */
  back(session: Session): void;
  /** Asks again for the file or folder that failed, when its failure can pass (`again`); does nothing for any other state. */
  retry(): void;
  close(): void;
}

/**
 * The refusals of a read that asking again another way cannot change: the host judged the path itself. `denied` is not one: the data plane says it for a kind
 * that does not open as for a paused host, and only the parts ask carries which (`not_previewable`), so the plain words come from it.
 */
const FINAL_REFUSALS: ReadonlySet<string> = new Set(["outside_folders", "not_found", "too_large", "not_allowed", "aborted", "busy"]);

/** The kinds the host serves whole on the data plane (pictures and PDF); every other file is read in parts. */
/** The files an Office reader draws from their parts (the host's whole-file answer is a picture, a PDF or words, and says `unavailable` of the rest). */
const OFFICE = new Set(["docx", "xlsx", "pptx"]);
const servedWhole = (path: string): boolean => !OFFICE.has(lastSegment(path).split(".").pop()?.toLowerCase() ?? "");

const lastSegment = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/** The folder a resolved path (`~/a/b.md`, `/a/b.md`) lies in, in the same form. */
const folderOf = (path: string): string => {
  const cut = path.lastIndexOf("/");
  return cut <= 0 ? (path.startsWith("~") ? "~" : "/") : path.slice(0, cut);
};

const joined = (folder: string, name: string): string => `${folder.replace(/\/+$/, "")}/${name}`;

/** Where one step back leads from what is open, or undefined when nothing is above it. */
function above(now: Opened): Return | undefined {
  if (now.phase === "folder") {
    const up = now.back.at(-1);
    return up === undefined ? undefined : { path: up, back: now.back.slice(0, -1) };
  }
  if (now.phase === "loading" || now.phase === "failed") {
    if (now.from !== undefined) return now.from;
    const up = now.folder?.back.at(-1);
    return up === undefined || now.folder === undefined ? undefined : { path: up, back: now.folder.back.slice(0, -1) };
  }
  return now.phase === "ready" ? now.from : undefined;
}

/** The name a link holds when it is a bare file name (no folder, not `~`), which the host may find under the session's folders; undefined for any other. */
export function bareName(raw: string): string | undefined {
  const name = raw.replace(/^(?:\.\/)+/, "");
  return name === "" || name.includes("/") || name.startsWith("~") || name.startsWith(".") ? undefined : name;
}

/** The other places a link's file may be, resolved as the link is, without the one already asked. */
function otherPaths(session: Session, hints: readonly string[] | undefined, from: string | undefined, asked: string): string[] {
  const out: string[] = [];
  for (const hint of hints ?? []) {
    const path = resolveCodePath(hint, from ?? session.folder);
    if (path !== undefined && path !== asked && !out.includes(path)) out.push(path);
  }
  return out;
}

export function createFilePreview(deps: PreviewDeps): UseBoundStore<StoreApi<PreviewState>> {
  let seq = 0;
  // what the last open asked, so Try again asks the same
  let asked: (() => void) | undefined;
  // the whole-file transfer in flight: a new open or a close ends it (the Mac is told to stop), so transfers never stack
  let transfer: AbortController | undefined;
  return create<PreviewState>((set, get) => {
    const letGo = () => {
      const now = get().opened;
      if (now.phase === "ready") now.held.release();
    };
    const begin = (): { readonly id: number; readonly current: () => boolean } => {
      transfer?.abort();
      letGo();
      seq += 1;
      const id = seq;
      return { id, current: () => seq === id };
    };

    // The folder at `path`, listed. `orFile`: a path that is no folder is tried as a file (a link that did not say which it names).
    const list = (session: Session, path: string, id: number, back: readonly string[], orFile: boolean, from?: Return): void => {
      const current = () => seq === id;
      const name = lastSegment(path);
      const here: Return = { path, back };
      set({ opened: { phase: "loading", id, name, got: 0, parts: 0, folder: here } });
      void (async () => {
        const got = await fetchFolder(() => deps.listing(session, path), { aborted: () => !current() });
        if (!current() || (!got.ok && got.code === "aborted")) return;
        if (got.ok) {
          set({ opened: { phase: "folder", id, path, name: got.name, entries: got.entries, more: got.more, truncated: got.truncated, back } });
          return;
        }
        // a name the host would not list (a hidden one, `.env`) may be a file it will say so of in the words of a file
        const detail = "detail" in got ? got.detail : undefined;
        if (orFile && ((got.code === "not_found" && detail === "not_a_folder") || (got.code === "not_allowed" && detail === "secret_store"))) {
          file(session, path, id, from, false);
          return;
        }
        set({
          opened: { phase: "failed", id, name, words: folderWords(got.code, detail, deps.host(session)), again: canTryAgain(got.code), folder: here },
        });
      })();
    };

    // The file at `path`, fetched. `orFolder`: a path the host says is no file is tried as a folder (a folder whose name has a dot in it).
    // `others`: where else the same file may be (paths this session named it by), asked in turn while the host says each is not there
    // `bare`: the link named the file by its bare name; when the folder and every path in `others` said it is not there, the host is asked to find it under the session's folders
    // and the newest match opens (the others are left unnamed)
    const file = (
      session: Session,
      path: string,
      id: number,
      from: Return | undefined,
      orFolder: boolean,
      others: readonly string[] = [],
      tried: readonly string[] = [],
      bare?: string,
    ): void => {
      const current = () => seq === id;
      const name = lastSegment(path);
      const origin = from === undefined ? null : { from };
      set({ opened: { phase: "loading", id, name, got: 0, parts: 0, ...origin } });
      void (async () => {
        // the whole-file ask carries a picture, a PDF or words, up to 64 MB, in 900 KiB parts; a host that does not (older, or an Office file) answers `unavailable`,
        // and the parts path (the tool plane, 4 MB) serves it as it always did
        transfer?.abort();
        const mine = new AbortController();
        transfer = mine;
        const onWhole = !servedWhole(path)
          ? undefined
          : deps.whole?.(
              session,
              path,
              (bytes, of) => {
                if (current()) set({ opened: { phase: "loading", id, name, got: bytes, parts: of ?? 0, ...origin } });
              },
              mine.signal,
            );
        const whole = onWhole === undefined ? undefined : await onWhole;
        // a refusal of the read itself is final; any other (not served whole, not reachable on the data plane) asks the same path in parts
        const got =
          whole !== undefined && (whole.ok || FINAL_REFUSALS.has(whole.code))
            ? whole
            : await fetchFile((part) => deps.file(session, path, part), {
                aborted: () => !current(),
                progress: (done, parts) => {
                  if (current()) set({ opened: { phase: "loading", id, name, got: done, parts, ...origin } });
                },
              });
        if (!current()) return;
        if (!got.ok) {
          if (got.code === "aborted") return;
          const detail = "detail" in got ? got.detail : undefined;
          if (orFolder && got.code === "not_found" && detail === "not_a_file") {
            list(session, path, id, from === undefined ? [] : [...from.back, from.path], false, from);
            return;
          }
          const next = others[0];
          if (got.code === "not_found" && detail !== "not_a_file" && next !== undefined) {
            file(session, next, id, from, orFolder, others.slice(1), [...tried, path], bare);
            return;
          }
          if (got.code === "not_found" && detail !== "not_a_file" && bare !== undefined && deps.find !== undefined) {
            const looked = [...tried, path];
            void deps.find(session, bare).then((found) => {
              if (!current()) return;
              const newest = found.ok ? found.paths.find((each) => !looked.includes(each)) : undefined;
              if (newest !== undefined) {
                file(session, newest, id, from, orFolder, [], looked);
                return;
              }
              set({
                opened: { phase: "failed", id, name, words: fileWords(got.code, detail, deps.host(session), looked), again: canTryAgain(got.code), ...origin },
              });
            });
            return;
          }
          const words = fileWords(got.code, detail, deps.host(session), [...tried, path]);
          set({ opened: { phase: "failed", id, name, words, again: canTryAgain(got.code), ...origin } });
          return;
        }
        const mime = mimeOf(got.name);
        let held: Held;
        try {
          held = await deps.hold(got.bytes, got.name, mime);
        } catch {
          if (current()) {
            set({ opened: { phase: "failed", id, name: got.name, words: fileWords("failed", undefined, deps.host(session)), again: true, ...origin } });
          }
          return;
        }
        if (!current()) {
          held.release();
          return;
        }
        set({ opened: { phase: "ready", id, name: got.name, mime, size: got.size, held, picture: isPicture(got.name), folder: folderOf(path), ...origin } });
      })();
    };

    return {
      opened: { phase: "idle" },
      open: (session, raw, from, options) => {
        asked = () => get().open(session, raw, from, options);
        const { id } = begin();
        const path = resolveCodePath(raw, from ?? session.folder);
        if (path === undefined) {
          set({ opened: { phase: "failed", id, name: lastSegment(raw), words: t`That link doesn’t point to a file.`, again: false } });
          return;
        }
        // a link that says it is a folder is one; a path with no extension is probably one, and a path with one probably a file: the host settles what it is
        if (options?.folder === true) list(session, path, id, [], false);
        else if (!hasExtension(lastSegment(path))) list(session, path, id, [], true);
        else file(session, path, id, undefined, true, otherPaths(session, options?.hints, from, path), [], options?.find ?? bareName(raw));
      },
      enter: (session, entry) => {
        const now = get().opened;
        if (now.phase !== "folder") return;
        const path = joined(now.path, entry.name);
        const back = [...now.back, now.path];
        const here: Return = { path: now.path, back: now.back };
        // Try again asks this entry again whatever is open by then (a failed entry leaves a failure open, not the folder it was in)
        const go = () => {
          const { id } = begin();
          if (entry.kind === "folder" || entry.kind === "guarded") list(session, path, id, back, false);
          // a link may lead to a folder or a file: the host judges where it leads, and says which
          else if (entry.kind === "link" && !hasExtension(entry.name)) list(session, path, id, back, true, here);
          else file(session, path, id, here, entry.kind === "link");
        };
        asked = go;
        go();
      },
      back: (session) => {
        const up = above(get().opened);
        if (up === undefined) {
          get().close();
          return;
        }
        const go = () => list(session, up.path, begin().id, up.back, false);
        asked = go;
        go();
      },
      retry: () => {
        const now = get().opened;
        if (now.phase !== "failed" || !now.again || asked === undefined) return;
        asked();
      },
      close: () => {
        asked = undefined;
        transfer?.abort();
        letGo();
        seq += 1;
        set({ opened: { phase: "idle" } });
      },
    };
  });
}

let whole: PreviewDeps["whole"];
/** The data plane's way to a whole file (./data/wholeFile.ts), provided by the host layout once it binds the transport; none, and every file is asked for in parts. */
export function provideWholeFile(next: PreviewDeps["whole"]): void {
  whole = next;
}

/** What the app's previews ask: the source Remote reads. The Files panel (./files-panel.ts) keeps a preview of its own over the same. */
export const codePreviewDeps: PreviewDeps = {
  file: (session, path, part) => {
    const source = useCode.getState().source;
    return source === undefined ? Promise.resolve({ ok: false, code: "unavailable" }) : source.file(session, path, part);
  },
  whole: (session, path, progress, signal) => whole?.(session, path, progress, signal),
  listing: (session, path) => {
    const source = useCode.getState().source;
    return source?.listing === undefined ? Promise.resolve({ ok: false, code: "unavailable" }) : source.listing(session, path);
  },
  find: (session, name) => {
    const source = useCode.getState().source;
    return source?.find === undefined ? Promise.resolve({ ok: false, code: "unavailable" }) : source.find(session, name);
  },
  hold,
  host: (session) => useCode.getState().snapshot.hosts.find((h) => h.id === session.hostId)?.label ?? t`Your Mac`,
};

/** The one the app uses: it asks the source Remote reads. */
export const useFilePreview = createFilePreview(codePreviewDeps);
