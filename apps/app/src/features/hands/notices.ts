/**
 * A macOS permission that went missing, told once (pure: no React, no bridge, no storage).
 *
 *   const { memo, tell } = notice(memo, state, entries);   // after every status read, with the activity log's newest entries
 *
 * Two ways a permission goes missing while Computer use is set up: the person turns it off in System Settings (the status says granted, then
 * not), or a step your Sylo started on this Mac comes back `needs_permission` (one it never had, or one turned off while Sylo was closed).
 * Either is told once. What was told stays quiet until it is back on, so it is told again only after it was granted and went missing again.
 *
 * Screen Recording and Full Disk Access have one more awkward case: macOS applies a grant only to a process started after it, so a grant made
 * while Sylo runs still reads as not granted until Sylo reopens (`needsReopen`).
 */
import type { ActivityEntry, HandsPermissions, HandsState, PermissionStatus } from "@/core/desktop/hands-commands";

import { dataPermission } from "./model";

/** The permissions watched for being turned off. Full Disk Access isn't: it reads as granted only after Sylo reopens, so a step that needed it is told when it comes back. */
export type Watched = "accessibility" | "screenRecording" | "calendars" | "contacts";
export const WATCHED: readonly Watched[] = ["accessibility", "screenRecording", "calendars", "contacts"];

/** What went missing: one macOS permission, or one the status can't name. */
export type Missing = { readonly kind: Watched | "fullDiskAccess" } | { readonly kind: "unknown" };

/** `off`: turned off in System Settings. `needed`: a step of your Sylo's on this Mac found it missing. */
export type Notice = { readonly missing: Missing; readonly how: "off" | "needed" };

/** What this Mac remembers between reads, and between launches. */
export type NoticeMemo = {
  /** Each watched permission as last read: granted or not. Unread ("unknown") leaves the last reading. */
  readonly seen: Partial<Record<Watched, boolean>>;
  /** The newest activity entry already looked at (-1: the log was empty); undefined before the first look, which tells nothing about older ones. */
  readonly lastSeq: number | undefined;
  /** What was told and isn't back yet (`missingKey`). */
  readonly told: readonly string[];
};

export const NO_MEMO: NoticeMemo = { seen: {}, lastSeq: undefined, told: [] };

/** The most entries one look reads: more than a burst of refused steps between two status reads. */
export const LOOK_AT = 20;

export function missingKey(missing: Missing): string {
  return missing.kind;
}

/** Whether a status says the permission is plainly not there (an unread one says nothing either way). */
function off(status: PermissionStatus): boolean {
  return status !== "granted" && status !== "unknown";
}

/** The watched permissions granted when last read and missing now. */
export function turnedOff(seen: NoticeMemo["seen"], permissions: HandsPermissions): Watched[] {
  return WATCHED.filter((kind) => seen[kind] === true && off(permissions[kind]));
}

/** A place macOS keeps behind Full Disk Access, as an activity entry names it (the same places as device-host rule 54). */
const GUARDED = /^((~|\/users\/[^/]+)\/(desktop|documents|downloads|movies|music|pictures)(\/|$)|\/volumes\/.)/;

/**
 * What a step refused for want of a permission was missing, as far as the status says: Full Disk Access for a guarded place, the app's own
 * data (Calendar, Contacts), then the two the Mac works with everywhere. The log says only that one was missing, never which.
 */
export function missingFor(entry: Pick<ActivityEntry, "target"> & { readonly op?: string }, state: Pick<HandsState, "permissions">): Missing {
  const target = entry.target.toLowerCase();
  // A step on a folder or file that macOS guards is turned away on Full Disk Access, with no app involved.
  // A step in the folders needs no other permission, and one on the home folder itself may be in a guarded folder under it.
  const inFolders = entry.op !== undefined && (entry.op.startsWith("files_") || entry.op === "software_install_file");
  if ((inFolders || GUARDED.test(target)) && off(state.permissions.fullDiskAccess)) return { kind: "fullDiskAccess" };
  const data = dataPermission(target);
  if (data && off(state.permissions[data])) return { kind: data };
  if (off(state.permissions.accessibility)) return { kind: "accessibility" };
  if (off(state.permissions.screenRecording)) return { kind: "screenRecording" };
  return { kind: "unknown" };
}

/** Whether what went missing is back, as the status says now. One the status can't name can't be seen coming back. */
export function isBack(missing: Missing, state: Pick<HandsState, "permissions">): boolean {
  if (missing.kind === "unknown") return false;
  return state.permissions[missing.kind] === "granted";
}

function fromKey(key: string): Missing {
  if (key === "fullDiskAccess") return { kind: "fullDiskAccess" };
  return (WATCHED as readonly string[]).includes(key) ? { kind: key as Watched } : { kind: "unknown" };
}

/** Whether a step ran: one that did shows nothing it needed was missing just then. */
function ran(entry: ActivityEntry): boolean {
  return entry.outcome === "allowed" || entry.outcome === "you_allowed";
}

/**
 * One status read, and the log's newest entries when they were read with it (undefined: not read this time). Gives what to tell now, newest
 * cause first, and the memo to keep. Nothing is told twice: a missing permission already told stays quiet until the status says it's back.
 * One the status can't name can't be seen coming back, so it stays quiet until a later step runs.
 */
export function notice(memo: NoticeMemo, state: Pick<HandsState, "permissions">, entries?: readonly ActivityEntry[]): { memo: NoticeMemo; tell: Notice[] } {
  const quiet = new Set(memo.told.filter((key) => !isBack(fromKey(key), state)));
  const tell: Notice[] = [];
  const consider = (one: Notice) => {
    const key = missingKey(one.missing);
    if (quiet.has(key)) return;
    quiet.add(key);
    tell.unshift(one);
  };

  let lastSeq = memo.lastSeq;
  if (entries !== undefined) {
    const after = lastSeq;
    // the first look only marks where the log stands: what was refused before this page looked isn't news
    const fresh = after === undefined ? [] : entries.filter((entry) => entry.seq > after).sort((a, b) => a.seq - b.seq);
    for (const entry of fresh) {
      if (ran(entry)) quiet.delete("unknown");
      else if (entry.code === "needs_permission") consider({ missing: missingFor(entry, state), how: "needed" });
    }
    lastSeq = entries.reduce((most, entry) => Math.max(most, entry.seq), lastSeq ?? -1);
  }
  // a turn-off read now is the newest cause of all
  for (const kind of turnedOff(memo.seen, state.permissions).reverse()) consider({ missing: { kind }, how: "off" });

  const seen = { ...memo.seen };
  for (const kind of WATCHED) {
    const status = state.permissions[kind];
    if (status !== "unknown") seen[kind] = status === "granted";
  }
  return { memo: { seen, lastSeq, told: [...quiet] }, tell };
}

/** The notices still worth showing: each until it's put away or what it names is back. */
export function stillShown(notices: readonly Notice[], state: Pick<HandsState, "permissions">): Notice[] {
  return notices.filter((one) => !isBack(one.missing, state));
}

/**
 * Screen Recording or Full Disk Access granted but not in effect: this page asked macOS for it (its prompt or its pane) and the status still says no. macOS
 * reads the grant only when Sylo starts, so the way on is to reopen; the person may also simply not have granted it, which reopening
 * doesn't harm.
 */
export function needsReopen(status: PermissionStatus, asked: boolean): boolean {
  return asked && status !== "granted";
}
