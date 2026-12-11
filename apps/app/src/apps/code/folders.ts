/**
 * The folders a new session can start in, by computer: what the computer says it knows (its Claude Code sessions and the projects in the folders the person
 * chose there, `remote_folders`), else, for one that cannot say (an older Sylo there), the folders of the sessions Remote already lists on it. Read when the
 * picker opens, and kept for a minute so opening it again is not another wait.
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { Session } from "./model";
import { folderName, isHomeFolder, isOff } from "./model";
import type { CodeSource, Folder, FolderAnswer } from "./source";
import { useCode } from "./store";

export const KEPT_MS = 60_000;
/**
 * "Remote is off" is the one answer a person changes by hand, on that computer, and then looks straight back at Remote to see it change: it is kept a few
 * seconds, not a minute, so the screen never keeps saying off for a computer they have just turned on.
 */
export const OFF_KEPT_MS = 5_000;
/**
 * The computer did not say (its answer was late, it was busy, or its Sylo can't): the folders of the sessions Remote lists stand in for it, and it is asked
 * again soon, never kept for a minute as if it had answered. A computer that is slow or busy at the moment the app opens is the usual way here, and a person
 * who opens the picker a few seconds later must see what it knows.
 */
export const RECENT_KEPT_MS = 10_000;

/**
 * How long the picker waits for a computer's folders before it stops saying "Asking this computer…": a computer that is slow, stale or gone from the account but still
 * listed would otherwise leave its heading on that line for as long as the connection waits for the call (tens of seconds). The ask stays out and a late answer is drawn.
 */
export const FOLDERS_SLOW_MS = 2_000;
/** A computer that did not answer in time is asked again this soon, when the picker draws next. */
export const LATE_KEPT_MS = 3_000;
/**
 * A picker that opens asks the computer again once what it said is older than this, and draws what it has meanwhile (the person may have started sessions elsewhere,
 * and a listing the computer cut short must not stand for a minute): a minute is how long the screens behind the picker trust it, not how long the picker does.
 */
export const PICKER_MAX_AGE_MS = 5_000;

export interface Known {
  readonly folders: readonly Folder[];
  /** `host`: the computer said. `recent`: the folders of the sessions listed on it. */
  readonly from: "host" | "recent";
  /** The computer said Remote is off there. */
  readonly off?: boolean;
  /** The computer has not answered within [`FOLDERS_SLOW_MS`]: the picker says so and offers to ask again. */
  readonly late?: true;
  readonly at: number;
}

interface FoldersState {
  readonly byHost: Readonly<Record<string, Known | "loading">>;
  /** When the person last started a session in, or picked, a folder here, by computer: it leads the picker at once, before the computer's own list has caught up. */
  readonly usedBy: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** `maxAgeMs` asks again what is older than that, though it is still kept: what was kept stays drawn until the new answer is in. */
  load: (source: CodeSource, hostId: string, sessions: readonly Session[], now?: number, again?: boolean, maxAgeMs?: number) => Promise<void>;
  /** A session was started in `path` on `hostId`, or the person picked it: it is the folder used last. */
  use: (hostId: string, path: string, at?: number) => void;
  clear: () => void;
}

/**
 * The folders in the order the picker draws them: those the person used here after the computer last listed them first, newest use first (the computer's own list
 * is by sessions it can see, and trails a start by up to a minute), then the rest as the computer said. A folder the computer does not list is added, and never
 * leaves it out; the computer stays the source of truth for what exists and for every folder not used here.
 */
export function withUsed(list: readonly Folder[], used: Readonly<Record<string, number>> | undefined): readonly Folder[] {
  if (used === undefined) return list;
  const paths = new Set(list.map((f) => f.path));
  const all: Folder[] = [...list];
  for (const path of Object.keys(used)) {
    if (!paths.has(path) && isHomeFolder(path)) all.push({ path, name: folderName(path), kind: "project" });
  }
  const usedAt = (f: Folder): number | undefined => {
    const at = used[f.path];
    return at !== undefined && at > (f.at ?? 0) ? at : undefined;
  };
  const first = all.filter((f) => usedAt(f) !== undefined).sort((a, b) => (usedAt(b) ?? 0) - (usedAt(a) ?? 0));
  if (first.length === 0) return list;
  const lead = new Set(first.map((f) => f.path));
  return [...first.map((f) => ({ ...f, at: usedAt(f), kind: "session" as const })), ...all.filter((f) => !lead.has(f.path))];
}

/**
 * The folders of a computer's listed sessions, newest first: all Remote knows of it when it can't be asked. Only the `~` form counts: the computer writes a folder
 * in its person's home as `~/…`, so a path it writes in full is outside that home, and `remote_start` takes none such (a session can only be started inside it).
 */
export function recentOn(sessions: readonly Session[], hostId: string): Folder[] {
  const seen = new Map<string, number>();
  for (const s of sessions) {
    if (s.hostId !== hostId || !/^~(\/|$)/.test(s.folder) || s.folder === "~") continue;
    seen.set(s.folder, Math.max(seen.get(s.folder) ?? 0, s.at));
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([path, at]) => ({ path, name: folderName(path), at, kind: "session" as const }));
}

/** A computer that did not answer: late, over what it said before when that stands, else over the folders of its sessions. */
function lateOver(held: Known | undefined, sessions: readonly Session[], hostId: string, at: number): Known {
  return held !== undefined ? { ...held, late: true, at } : { folders: recentOn(sessions, hostId), from: "recent", late: true, at };
}

function keptFor(known: Known): number {
  if (known.off === true) return OFF_KEPT_MS;
  if (known.late === true) return LATE_KEPT_MS;
  return known.from === "host" ? KEPT_MS : RECENT_KEPT_MS;
}

/**
 * What the picker lists for a computer: what it said, else the folders of the sessions Remote lists on it as they stand now (not as they stood when it was
 * asked, which may have been before any session had come), and undefined only while it is being asked and nothing is known yet.
 */
export function foldersOn(known: Known | "loading" | undefined, sessions: readonly Session[], hostId: string): readonly Folder[] | undefined {
  if (known !== undefined && known !== "loading" && known.from === "host") return known.folders;
  const recent = recentOn(sessions, hostId);
  return known === undefined || known === "loading" ? (recent.length > 0 ? recent : undefined) : recent;
}

/** Whether a computer was asked and has not answered within [`FOLDERS_SLOW_MS`] (and has since said nothing). */
export function lateOn(known: Known | "loading" | undefined): boolean {
  return known !== undefined && known !== "loading" && known.late === true;
}

/** The computers whose `remote_folders` ask is out: an ask can take as long as a busy computer needs, and the screens that call `load` re-run on every change of the sessions meanwhile. */
const asking = new Set<string>();

export const useFolders = create<FoldersState>((set, get) => ({
  byHost: {},
  usedBy: {},
  use: (hostId, path, at = Date.now()) => set((s) => ({ usedBy: { ...s.usedBy, [hostId]: { ...s.usedBy[hostId], [path]: at } } })),
  load: async (source, hostId, sessions, now = Date.now(), again = false, maxAgeMs) => {
    const known = get().byHost[hostId];
    const fresh = known !== undefined && known !== "loading" && now - known.at < Math.min(keptFor(known), maxAgeMs ?? Number.POSITIVE_INFINITY);
    if (!again && (known === "loading" || asking.has(hostId) || fresh)) return;
    // what the computer said stands on screen while it is asked again: a slow or silent computer is called late over it, and does not replace it with less
    const held = known !== undefined && known !== "loading" && known.from === "host" && !again ? known : undefined;
    asking.add(hostId);
    set((s) => ({ byHost: { ...s.byHost, [hostId]: known === undefined || known === "loading" || again ? "loading" : known } }));
    let said: FolderAnswer | undefined;
    let waited = false;
    try {
      const asked = Promise.resolve(source.folders?.(hostId)).catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<"slow">((resolve) => {
        timer = setTimeout(() => resolve("slow"), FOLDERS_SLOW_MS);
      });
      const first = await Promise.race([asked, slow]);
      clearTimeout(timer);
      if (first === "slow") {
        waited = true;
        // not answered yet: say so now, with what the sessions know, and draw the answer if it still comes
        set((s) => ({ byHost: { ...s.byHost, [hostId]: lateOver(held, sessions, hostId, Date.now()) } }));
        said = await asked;
      } else {
        said = first;
      }
    } finally {
      asking.delete(hostId);
    }
    // a computer that did not answer (its link is down, it is slow) keeps what it last said: the picker never empties because an ask went unanswered, and it is asked
    // again at the short interval
    const kept = known !== undefined && known !== "loading" && known.from === "host" && known.off !== true ? known : undefined;
    const stamp = waited ? Date.now() : now;
    // an ask that ended with no answer (a call that failed, ran out of time or was refused, a computer paused) is as late as one still out: said so, and asked again soon
    const next: Known =
      said === undefined
        ? kept !== undefined
          ? { ...kept, at: stamp - KEPT_MS + RECENT_KEPT_MS }
          : { folders: recentOn(sessions, hostId), from: "recent", at: stamp }
        : said.unanswered === true
          ? lateOver(held, sessions, hostId, stamp)
          : { folders: said.folders, from: "host", at: stamp, ...(said.off === true ? { off: true } : {}) };
    set((s) => ({ byHost: { ...s.byHost, [hostId]: next } }));
  },
  clear: () => set({ byHost: {} }),
}));

/**
 * Asks each computer that is on what it can start in, as Remote's screens come up and again when the list of sessions changes (kept for a minute, so
 * this is not a call each time): the answer is what says a computer has Remote off, which the top of Remote, its rows and the picker all read.
 */
export function useAskFolders(): void {
  const source = useCode((s) => s.source);
  const load = useFolders((s) => s.load);
  // asked from the store itself: this runs for every change of the list and draws nothing, so a line arriving in an open thread does not draw the layout that calls it
  useEffect(() => {
    if (!source) return;
    const ask = () => {
      const { hosts, sessions } = useCode.getState().snapshot;
      for (const h of hosts) if (h.online) void load(source, h.id, sessions);
    };
    ask();
    return useCode.subscribe((state, before) => {
      if (state.snapshot.hosts !== before.snapshot.hosts || state.snapshot.sessions !== before.snapshot.sessions) ask();
    });
  }, [source, load]);
}

/** The computers that have Remote off, from what each has said of its folders and its sessions. */
export function useOffHosts(): ReadonlySet<string> {
  const byHost = useFolders((s) => s.byHost);
  // the ids as one string: a change of the list that leaves the same computers off draws nothing
  const off = useCode((s) =>
    s.snapshot.hosts
      .filter((h) => h.online && isOff(byHost[h.id], s.snapshot.sessions, h.id))
      .map((h) => h.id)
      .join("\n"),
  );
  return useMemo(() => new Set(off === "" ? [] : off.split("\n")), [off]);
}
