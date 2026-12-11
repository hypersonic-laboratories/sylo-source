/**
 * Computer use, from the Mac's status to what the page shows (pure: no React, no bridge).
 *
 *   folderRows(state)               the Folders list: one row per chosen folder, its settings in a line
 *   choices("delete")               all three, as see and change
 *   shown(folder.change, draft, key) what a control shows: the Mac's setting, or the person's choice while the Mac decides
 *
 * There is no app list: Sylo can use any app on this Mac, and the only settings are the folders'.
 *
 * The page can only tighten. A change that loosens (Deny to Ask, Ask to Allow, choosing a folder, resuming) is the Mac's to apply, after its
 * own confirmation, so a control shows such a choice as waiting (`tentative`) and goes back to what the Mac says once it answered.
 */
import type { ChosenFolder, FolderClass, HandsState, OpClass, PermissionStatus, PolicyChange, Refusal, Verdict } from "@/core/desktop/hands-commands";
import { VERDICTS } from "../../core/desktop/hands-commands";

import { actingName } from "./activity";
import { folderPart, PERMISSION, permissionStatus, refusalNote as refusalNotes, syloFolderLine, unconfirmed } from "./words";

/** Allow is the least strict, Deny the strictest (the host orders them the same). */
const STRICTNESS: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 };

/** Whether going from `from` to `to` lets your Sylo do more: only the Mac applies that, after asking the person itself. */
export function loosens(from: Verdict, to: Verdict): boolean {
  return STRICTNESS[to] < STRICTNESS[from];
}

/** The choices a kind of action offers. A send has no folder setting; the rest take all three. */
export function choices(cls: OpClass): readonly Verdict[] {
  return cls === "send" ? ["ask", "deny"] : VERDICTS;
}

export const FOLDER_CLASSES: readonly FolderClass[] = ["see", "change", "delete"];

/** A control's choice while the Mac decides. `tentative`: it would loosen, so it isn't in effect unless the Mac says so. */
export type Draft = { key: string; verdict: Verdict; tentative: boolean };

/** The key of one control: a folder's setting for one kind of action. */
export function controlKey(kind: "folder", id: string, cls: OpClass): string {
  return `${kind}:${id}:${cls}`;
}

export function draftFor(key: string, from: Verdict, to: Verdict): Draft {
  return { key, verdict: to, tentative: loosens(from, to) };
}

/**
 * What a control shows: the person's choice while its request is out, and otherwise only what the Mac says. The choice waits whenever it is
 * looser than the Mac's setting as last read, even one the page took for a tightening from a status that had gone stale.
 */
export function shown(actual: Verdict, draft: Draft | null, key: string): { verdict: Verdict; tentative: boolean } {
  if (draft?.key !== key) return { verdict: actual, tentative: false };
  return { verdict: draft.verdict, tentative: draft.tentative || loosens(actual, draft.verdict) };
}

/** The request for one control's new setting. */
export function changeOf(_kind: "folder", id: string, cls: OpClass, verdict: Verdict): PolicyChange | null {
  if (!choices(cls).includes(verdict)) return null;
  return cls === "send" ? null : { kind: "setFolder", folder: id, class: cls, verdict };
}

/** Whether setup has anything to show for itself: a folder chosen. */
export function isSetUp(state: HandsState): boolean {
  return state.folders.length > 0;
}

export function folderSummary(folder: ChosenFolder): string {
  if (folder.sylo && folder.see === "allow" && folder.change === "allow" && folder.delete === "allow") return syloFolderLine();
  return [folderPart().see[folder.see], folderPart().change[folder.change], folderPart().delete[folder.delete]].join(" · ");
}

export type TargetRow = { kind: "folder"; id: string; title: string; line: string; icon: string | undefined; gone: boolean };

/** The Folders list: the Sylo folder first, then the rest in the Mac's order. */
export function folderRows(state: HandsState): TargetRow[] {
  const rows = state.folders.map((folder): TargetRow & { sylo: boolean } => ({
    kind: "folder",
    id: folder.folder,
    title: folder.folder,
    line: folderSummary(folder),
    icon: undefined,
    gone: false,
    sylo: folder.sylo,
  }));
  return [...rows.filter((row) => row.sylo), ...rows.filter((row) => !row.sylo)].map(({ sylo: _sylo, ...row }) => row);
}

/**
 * What Sylo can't work without, as macOS says right now (never a memory of an earlier reading): Accessibility. Screen Recording and Full Disk
 * Access are optional: the Mac reads apps through their text, and asks about files itself.
 */
export type Lack = { readonly kind: "accessibility" };

export function lacks(state: Pick<HandsState, "permissions">): Lack[] {
  return state.permissions.accessibility !== "granted" ? [{ kind: "accessibility" }] : [];
}

/** What a lack is called to the person: the permission's own name. */
export function lackTitle(lack: Lack): string {
  return PERMISSION[lack.kind].title;
}

/**
 * The status card. Never ahead of the Mac: "on" needs it linked, not paused and nothing it can't work without missing.
 * - `asking`: its own Ask is open, waiting for the person · `working`: it is working in an app · `on`: ready when asked
 * - `needs`: linked and not paused, but macOS has not allowed something it can't work without (`lacks`): never shown as On
 * - `paused` · `unlinked`: set up here, but not working for your Sylo yet · `new`: not set up yet
 */
export type Status = { kind: "new" | "unlinked" | "paused" | "asking" | "working" | "needs" | "on"; app?: string; lacks?: readonly Lack[] };

export function statusOf(state: HandsState): Status {
  if (!isSetUp(state) && !state.linked) return { kind: "new" };
  if (state.paused) return { kind: "paused" };
  if (!state.linked) return { kind: "unlinked" };
  if (state.asking) return { kind: "asking" };
  if (state.acting !== undefined) {
    return { kind: "working", app: actingName(state.acting) };
  }
  const missing = lacks(state);
  if (missing.length) return { kind: "needs", lacks: missing };
  return { kind: "on" };
}

/**
 * What a permission's row offers. macOS shows its own prompt once: where it says it never asked, or where it doesn't say and this page
 * hasn't asked yet, the row asks; after that only System Settings can change it.
 */
export function permissionAction(status: PermissionStatus, asked: boolean): "none" | "ask" | "settings" {
  if (status === "granted") return "none";
  if (status === "notAsked") return "ask";
  if (status === "denied") return "settings";
  return asked ? "settings" : "ask";
}

/**
 * The permissions of full permission, in the order the page lists them: all three are asked on one page, and each can be skipped. Automation is
 * not one of them, as it has no status to read: the Apps row beside them has macOS ask about the common apps together, and macOS asks about
 * any other app itself the first time Sylo works in it.
 */
export const FULL_KINDS = ["accessibility", "fullDiskAccess", "screenRecording"] as const;
export type FullKind = (typeof FULL_KINDS)[number];

/** A row's status word, and whether it is a yes. Full Disk Access has no prompt, so macOS may not say where it stands. */
export function standing(kind: FullKind, state: Pick<HandsState, "permissions">): { text: string; ok: boolean } {
  const status = state.permissions[kind];
  if (kind === "fullDiskAccess" && status === "unknown") return { text: unconfirmed(), ok: false };
  return { text: permissionStatus()[status], ok: status === "granted" };
}

/**
 * What a full-permission row offers. Accessibility and Screen Recording ask with macOS's prompt once (permissionAction); Full Disk Access
 * has no prompt, only its pane. A row that is a yes offers nothing.
 */
export function rowAction(kind: FullKind, state: Pick<HandsState, "permissions">, asked: boolean): "none" | "ask" | "settings" {
  if (standing(kind, state).ok) return "none";
  if (kind === "fullDiskAccess") return "settings";
  return permissionAction(state.permissions[kind], asked);
}

/** The system permissions an app's own data sits behind (Calendar's events, Contacts' cards), by bundle id. */
export function dataPermission(app: string): "calendars" | "contacts" | null {
  const id = app.toLowerCase();
  if (id === "com.apple.ical") return "calendars";
  return id === "com.apple.addressbook" ? "contacts" : null;
}

/** What to say after the Mac refused a request, or nothing: a No in its own confirmation needs no words, the control going back says it. */
export function refusalNote(code: Refusal): string | undefined {
  return refusalNotes()[code];
}
