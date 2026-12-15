/**
 * What the storage screens draw, made from the one reading (core/files/drive-usage): the five parts with their words, the apps by name, the room that is
 * left, and the largest things to let go of. Pure functions here (./use.ts reads the app's own stores).
 *
 *   viewOf(usage, plan)        // the whole view; `parts` is undefined for an older Sylo (the screens then show the one bar)
 *   makeRoom(view, items)      // the three biggest things, apps and files together, largest first
 *   usedWords(view)            // "1.2 GB of 5 GB used", the Plan screen's words
 */

import { t } from "@lingui/core/macro";
import type { StorageOverage } from "@sylo/protocol/client/files";
import { appById } from "@/apps/registry";
import { appTotal, DRIVE_CLASSES, type DriveClass, type DrivePlace, type DriveUsage, type Room, roomOf } from "@/core/files/drive-usage";
import { driveFullBody, driveFullTitle, driveNearlyFullBody, driveNearlyFullTitle } from "@/core/files/storage-words";
import { isPinned } from "@/core/server/pinned";
import { amount } from "../../settings/amount";
import { libraryRoom } from "../room";
import type { LibraryItem } from "../types";
import { sizeOf } from "../words";

export const partLabel = (id: DriveClass): string => {
  switch (id) {
    case "files":
      return t`Files`;
    case "photos":
      return t`Photos and video`;
    case "apps":
      return t`Apps`;
    case "memory":
      return t`Memory and Journal`;
    case "other":
      return t`Other`;
  }
};

export type PartRow = { id: DriveClass; bytes: number };
export type AppRow = { id: string; name: string; files: number; data: number; total: number; count: number };

export type StorageView = {
  used: number;
  limit: number;
  /** What is left of the room, never below zero. */
  free: number;
  room: Room;
  /** The plan's name ("Plus"), when it is known; `planWords` says it. */
  plan?: string;
  /** On a Pod: what gives the room ("This Mac"), or "" where the computer has no name (`givenByWords` says it). */
  givenBy?: string;
  /** The five parts in the bar's order, adding up to `used`; undefined when this Sylo sent only the two numbers. */
  parts: PartRow[] | undefined;
  apps: AppRow[];
  places?: readonly DrivePlace[];
  /** Storage kept past the plan, and whether a save that grows it waits (client protocol, rule 780); absent while the plan holds everything. */
  overage?: StorageOverage;
  /** A pinned install's: its server has no plan and no limit, so no bar, no room left and no plan is shown (core/server/pinned.ts). */
  unbounded?: true;
  /** The documents are held in the Drive (`docs_in_drive`, rule 430): the count of saved items is no limit, so only the bar speaks. */
  docsInDrive?: true;
  /** The bytes in Trash, part of `used`: emptying it frees them (capability `drive_trash`); absent when none or this Sylo has no Trash. */
  trash?: number;
};

/** "Podcast clips" for `podcast-clips`; what the registry calls an app it ships. */
export function appName(id: string): string {
  if (id === "dev") return t`Your own apps`;
  const known = appById(id)?.name;
  if (known) return known;
  const words = id.split(/[-_]/).filter(Boolean).join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function viewOf(
  usage: Pick<DriveUsage, "used" | "limit" | "parts" | "apps" | "places" | "overage" | "docsInDrive" | "trash">,
  planName?: string,
  nameOf: (id: string) => string = appName,
): StorageView {
  const store = usage.places?.find((p) => p.role === "store" && p.kind === "disk");
  return {
    used: usage.used,
    limit: usage.limit,
    free: Math.max(0, usage.limit - usage.used),
    // Past the plan the balance decides: paid, nothing waits; unpaid, saves that grow wait, which is what "full" tells.
    room: usage.overage ? (usage.overage.held ? "full" : "ok") : roomOf(usage.used, usage.limit),
    ...(store ? { givenBy: store.name ?? "" } : planName && !isPinned() ? { plan: planName } : {}),
    ...(isPinned() ? { unbounded: true as const } : {}),
    parts: usage.parts ? DRIVE_CLASSES.map((id) => ({ id, bytes: usage.parts?.find((p) => p.class === id)?.bytes ?? 0 })) : undefined,
    apps: (usage.apps ?? []).map((a) => ({ id: a.app, name: nameOf(a.app), files: a.files, data: a.data, total: appTotal(a), count: a.count })),
    ...(usage.places ? { places: usage.places } : {}),
    ...(usage.overage ? { overage: usage.overage } : {}),
    ...(usage.docsInDrive ? { docsInDrive: true as const } : {}),
    ...(usage.trash ? { trash: usage.trash } : {}),
  };
}

/**
 * The storage as the screens draw it from the reading: the reading itself, or (only in the sample-data build) the plan's sample before one. A signed-in
 * build never draws from the sample: the plan store holds one there too, and a number nobody read must not reach the screen.
 */
export function readingView(args: {
  usage: DriveUsage | undefined;
  sample: { used: number; limit: number | null };
  plan?: string | undefined;
  mock: boolean;
  /** What an app is called: the Hub's catalogue's title where it lists the app (hub/use-app-faces), the registry's or its id made readable where it does not. */
  nameOf?: (id: string) => string;
}): StorageView | undefined {
  if (args.usage) return viewOf(args.usage, args.plan, args.nameOf);
  return args.mock && args.sample.limit ? viewOf({ used: args.sample.used, limit: args.sample.limit }, args.plan, args.nameOf) : undefined;
}

/** Where the storage line goes: the breakdown once the reading has one, and until then (every Sylo today) Plan and Sparks, where it always went. */
export const lineOpens = (view: Pick<StorageView, "parts"> | undefined): "breakdown" | "plan" => (view?.parts !== undefined ? "breakdown" : "plan");

/** Whether a source can clear an app's data: where it cannot, no screen offers Clear. */
export const canClear = (source: { clearApp?: unknown }): boolean => source.clearApp !== undefined;

/** Whether to offer "Clear this app's data" for an app: it holds something, and the source can clear it. */
export const offersClear = (row: Pick<AppRow, "total"> | undefined, source: { clearApp?: unknown }): boolean =>
  row !== undefined && row.total > 0 && canClear(source);

/** The reading could not be had: it has missed the Library list's own count (./library-store SLOW_AFTER) and there is still nothing to draw. */
export const unreadable = (view: StorageView | undefined, misses: number, after: number): boolean => view === undefined && misses >= after;

/** "Plus plan". */
export const planWords = (plan: string): string => t`${plan} plan`;

/** What gives a Pod's room: the computer's own name, else "This computer". */
export const givenByWords = (givenBy: string): string => givenBy || t`This computer`;

export const usedWords = (view: Pick<StorageView, "used" | "limit" | "unbounded">): string => {
  const used = sizeOf(view.used);
  if (view.unbounded) {
    return t`${used} used`;
  }
  const limit = sizeOf(view.limit);
  return t`${used} of ${limit} used`;
};

/** The toast after an app's data is cleared. */
export function clearedWords(name: string, freed: number): string {
  const size = sizeOf(freed);
  return t`Cleared data for ${name}. ${size} freed.`;
}

/** What a Drive near its limit or at it tells: which limit it is, so the words and the bar never disagree about it. */
export type Notice = { room: Exclude<Room, "ok">; kind: "space" | "items"; title: string; body: string };

/**
 * What is kept past the plan, in a line under the used heading: paid from Sparks, what it costs a month; unpaid, that new saves wait. Sizes from `sizeOf`, Sparks from
 * `amount` (rounded down, so "about" never overstates what is left).
 */
export function overageWords(overage: StorageOverage | undefined): string | undefined {
  if (!overage) return undefined;
  const over = sizeOf(overage.bytes);
  if (overage.held) return t`${over} over your plan. New saves wait until you add Sparks or free up space.`;
  const sparks = amount(overage.monthly);
  return t`${over} over your plan, about ${sparks} Sparks a month`;
}

/** The words for the space the bar shows (the typed `drive_full` words, `core/files/storage-words.ts`), or undefined while there is room. `past` is storage kept past the plan, unpaid. */
export function roomWords(room: Room, pod: boolean, past = false): { title: string; body: string } | undefined {
  if (room === "full") {
    return { title: driveFullTitle(), body: driveFullBody({ pod, past }) };
  }
  return room === "near" ? { title: driveNearlyFullTitle(), body: driveNearlyFullBody() } : undefined;
}

function itemWords(room: Exclude<Room, "ok">): { title: string; body: string } {
  return room === "full"
    ? { title: t`You have reached the limit on saved items.`, body: t`Delete a few so new ones can be saved.` }
    : { title: t`You are near the limit on saved items.`, body: t`Delete a few so new ones can be saved.` };
}

/**
 * The one notice a Drive shows. The bar's own limit (the space your Sylo reads) speaks first, in the typed words; the documents' own count (../room.ts) speaks
 * only when it is tighter than the space and says it is the saved items it counts, so "nearly full" never sits over a bar that is nearly empty.
 */
export function noticeOf(
  view: { room: Room; givenBy?: string | undefined; overage?: StorageOverage | undefined; docsInDrive?: true | undefined } | undefined,
  items: readonly LibraryItem[],
): Notice | undefined {
  const space = view?.room ?? "ok";
  // Where the documents are held in the Drive, 600 items is no limit: the bar's room is the only one (client protocol, rule 430, `docs_in_drive`).
  const kept = view?.docsInDrive === true ? "ok" : libraryRoom(items);
  if (kept !== "ok" && (space === "ok" || (space === "near" && kept === "full"))) return { room: kept, kind: "items", ...itemWords(kept) };
  const words = space === "ok" ? undefined : roomWords(space, view?.givenBy !== undefined, view?.overage?.held === true);
  return words && space !== "ok" ? { room: space, kind: "space", ...words } : undefined;
}

export type Thing =
  | { kind: "app"; id: string; name: string; note: string; bytes: number }
  | { kind: "item"; id: string; name: string; note: string; bytes: number };

/** "Emptying Trash frees 1.2 GB.", or nothing when Trash holds nothing: said under a full or nearly full Drive. */
export function trashFreesWords(view: Pick<StorageView, "trash"> | undefined): string | undefined {
  if (!view?.trash) return undefined;
  const freed = sizeOf(view.trash);
  return t`Emptying Trash frees ${freed}.`;
}

/** The biggest things, apps and files together: what to look at first to make room. */
export function makeRoom(view: Pick<StorageView, "apps">, items: readonly LibraryItem[], count = 3): Thing[] {
  const things: Thing[] = view.apps.map((a) => ({ kind: "app", id: a.id, name: a.name, note: t`App`, bytes: a.total }));
  for (const item of items) {
    if (item.kind !== "link")
      things.push({ kind: "item", id: item.id, name: item.title, note: item.kind === "photo" ? t`Photos and video` : t`Files`, bytes: item.file.bytes });
  }
  return things.sort((a, b) => b.bytes - a.bytes).slice(0, count);
}

/** Whether `id` is one of the apps in the person's record: the ones they have, this build's and a Hub tool app they added alike. */
export const installedIn = (entries: readonly { readonly app: string }[], id: string): boolean => entries.some((entry) => entry.app === id);

/** An app the reading no longer lists (cleared, or one the person has that has kept nothing yet): an empty folder under its name. */
export const emptyRow = (id: string, nameOf: (id: string) => string = appName): AppRow => ({ id, name: nameOf(id), files: 0, data: 0, total: 0, count: 0 });

/**
 * The folder an app's page shows, from the reading: the app's row when it keeps something; an empty folder for an app the person has (`installed`, from their
 * own record of apps, so a Hub app they added counts as much as one this build ships), the person's own apps' `dev`, or one this page saw keep something (so a
 * Clear leaves "empty", not "gone"); and nothing for an id that is none of them, which the page then says is not found. A name is never made from an id
 * nobody here has.
 */
export function appRowOf(
  view: Pick<StorageView, "apps">,
  id: string,
  installed: (id: string) => boolean,
  wasListed = false,
  nameOf: (id: string) => string = appName,
): AppRow | undefined {
  const listed = view.apps.find((a) => a.id === id);
  if (listed) return listed;
  return wasListed || id === "dev" || installed(id) ? emptyRow(id, nameOf) : undefined;
}

/** What the room left reads as: its size, or "None" when the Drive is full (never "0 KB"). */
export const freeWords = (bytes: number): string => (bytes <= 0 ? t`None` : sizeOf(bytes));
