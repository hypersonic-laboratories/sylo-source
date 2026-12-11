/**
 * The photo roll at the top of the attach sheet, as plain functions the sheet only draws: what the phone's photo permission means for the sheet,
 * when the system is asked, which photos are chosen, and how big a tile is. The roll is the newest photos on the device, read there and sent
 * nowhere; only the ones tapped are staged.
 */
import type { RecentPhoto, RollSource } from "./pick-types";

/**
 * The photo permission as the sheet sees it. `unavailable` is a window with no library to read (the web) or a build without the module;
 * `undetermined` is a phone that has not been asked.
 */
export type PhotoAccess = "granted" | "limited" | "denied" | "undetermined" | "unavailable";

/** What the system answers of a photo permission: granted (with `limited` when the person allowed only some photos), and whether it may be asked again. */
export type Permission = { granted: boolean; canAskAgain: boolean; accessPrivileges?: "all" | "limited" | "none" };

/** The system's answer as the sheet sees it: some photos allowed is `limited`; refused for good is `denied`; not yet answered is `undetermined`. */
export function accessFrom(permission: Permission): PhotoAccess {
  if (permission.granted) return permission.accessPrivileges === "limited" ? "limited" : "granted";
  return permission.canAskAgain ? "undetermined" : "denied";
}

/**
 * Whether this build can list the newest photos. A store build of Android declares no photo permission (Google Play asks a core-functionality
 * declaration for one, and the system's own picker behind Photos needs none: app.config.ts, STORE_ANDROID_BLOCKED_PERMISSIONS), so it has no roll;
 * the sheet then draws its choices as a list. iOS keeps the roll in a store build, with its photo reason.
 */
export function libraryRollAvailable(platform: string, store: boolean, hasModule: boolean): boolean {
  return hasModule && !(platform === "android" && store);
}

/** What the sheet draws above its choices: the roll, room kept for it while the permission is read, or nothing at all. */
export type RollShows = "photos" | "checking" | "nothing" | "allow";

/** How the three choices lie: side by side under a roll, else a plain vertical list. */
export type ChoicesLie = "row" | "list";

export type SheetLayout = { roll: RollShows; choices: ChoicesLie };

/**
 * What the sheet draws. A refused permission, a window that cannot read photos and a library with none to show leave no roll and no words
 * about it: the choices become a vertical list. `access` null is the moment before the permission is read, and `photos` null the moment
 * before the newest are listed; both keep the roll's room so the sheet does not jump when they arrive.
 */
export function sheetLayout(access: PhotoAccess | null, photos: number | null): SheetLayout {
  if (access === null) return { roll: "checking", choices: "row" };
  // a phone that has not been asked, or that refused, still gets the strip: the camera tile and one that says how to allow the photos
  if (access === "denied" || access === "undetermined") return { roll: "allow", choices: "row" };
  if (access === "unavailable") return { roll: "nothing", choices: "list" };
  if (photos === null) return { roll: "checking", choices: "row" };
  return photos > 0 ? { roll: "photos", choices: "row" } : { roll: "nothing", choices: "list" };
}

/** One tile of the strip: the camera shortcut first, then the photos, then (when the photos are few or none) the tile that gets more of them allowed. */
export type RollItem =
  | { kind: "camera"; id: "tile:camera" }
  | { kind: "photo"; id: string; photo: RecentPhoto }
  | { kind: "allow"; id: "tile:allow"; how: "ask" | "settings" };

/**
 * The strip's tiles. The camera shortcut leads when the device has a camera. A phone not yet asked ends with a tile that asks; one that refused, or allowed only
 * some photos, ends with a tile that opens the system's Settings (the system will not ask again).
 */
export function rollItems(camera: boolean, access: PhotoAccess | null, photos: readonly RecentPhoto[] | null): RollItem[] {
  const out: RollItem[] = [];
  if (camera) out.push({ kind: "camera", id: "tile:camera" });
  for (const photo of photos ?? []) out.push({ kind: "photo", id: photo.id, photo });
  if (access === "undetermined") out.push({ kind: "allow", id: "tile:allow", how: "ask" });
  else if (access === "denied" || access === "limited") out.push({ kind: "allow", id: "tile:allow", how: "settings" });
  return out;
}

/** What the sheet has read of the roll: the permission, and the newest photos once the person has allowed them (`null` before, or without it). */
export type RollRead = { access: PhotoAccess; photos: RecentPhoto[] | null };

async function listed(source: RollSource, access: PhotoAccess): Promise<RollRead> {
  if (access !== "granted" && access !== "limited") return { access, photos: null };
  return { access, photos: await source.newest(ROLL_COUNT).catch((): RecentPhoto[] => []) };
}

/**
 * What the sheet reads when it opens. It never asks the system for anything: pressing "+" only shows the sheet (Sylo asks for a permission only
 * for a payment or the Vault, and for the camera or photos the person picks). A phone that has not been asked has no roll until the person
 * chooses "Recent photos" (`allowRoll`); a phone that was allowed lists the newest at once.
 */
export async function readRoll(source: RollSource): Promise<RollRead> {
  const access: PhotoAccess = source.available() ? await source.access().catch((): PhotoAccess => "denied") : "unavailable";
  return listed(source, access);
}

/** The person chose "Recent photos": the system is asked now, and the roll listed if it was allowed. */
export async function allowRoll(source: RollSource): Promise<RollRead> {
  return listed(source, await source.ask().catch((): PhotoAccess => "denied"));
}

/** A photo's date: when it was taken, else (a pushed or downloaded file, which has none) when the file was last written. */
export function photoTime(a: { creationTime?: number; modificationTime?: number }): number {
  return a.creationTime && a.creationTime > 0 ? a.creationTime : (a.modificationTime ?? 0);
}

/** Unique by id, newest first by `photoTime`, at most `count`. */
export function newestFirst<T extends { id: string; creationTime?: number; modificationTime?: number }>(assets: readonly T[], count: number): T[] {
  const seen = new Map<string, T>();
  for (const a of assets) if (!seen.has(a.id)) seen.set(a.id, a);
  return [...seen.values()].sort((a, b) => photoTime(b) - photoTime(a)).slice(0, count);
}

/** Tap a photo: chosen → unchosen, else chosen at the end (its number is its place). Refused, unchanged, once `limit` are chosen (`full`). */
export function toggleChoice(chosen: readonly string[], id: string, limit: number): { next: string[]; full: boolean } {
  if (chosen.includes(id)) return { next: chosen.filter((each) => each !== id), full: false };
  if (chosen.length >= limit) return { next: [...chosen], full: true };
  return { next: [...chosen, id], full: false };
}

/** The chosen photos in the order they were chosen; one no longer in the roll is dropped. */
export function chosenPhotos<T extends { id: string }>(chosen: readonly string[], photos: readonly T[]): T[] {
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  return chosen.map((id) => byId.get(id)).filter((photo): photo is T => photo !== undefined);
}

/** The hairline between two photos in the roll. */
export const ROLL_GAP = 2;
/** How many of the newest photos the roll lists. */
export const ROLL_COUNT = 30;
/** About how wide a tile is, and the fewest across: the roll shows as many whole tiles as its width holds at about this size. */
export const ROLL_TILE = 104;
export const ROLL_MIN_ACROSS = 3;
/** The least a tile is, whatever the width. */
const ROLL_MIN_TILE = 72;

/** How many whole tiles a roll `width` wide shows, before the cut-off one. */
export function tilesAcross(width: number): number {
  return Math.max(ROLL_MIN_ACROSS, Math.floor(width / ROLL_TILE));
}

/** A tile's side for a roll `width` wide: whole tiles and 0.4 of the next across it, so one is always cut off at the edge to say it scrolls. */
export function tileSize(width: number): number {
  return Math.max(ROLL_MIN_TILE, Math.floor((width - 2 * ROLL_GAP) / (tilesAcross(width) + 0.4)));
}

/** How long the sheet's tiles ignore taps after it opens: a second tap on the "+" (or a double tap) lands on the tile over it, the Camera's. */
export const TAP_GUARD_MS = 280;

/** Whether a tap `now` is taken, for a sheet opened at `openedAt` (both in ms): not within the guard of the opening. */
export function tapsAccepted(openedAt: number, now: number): boolean {
  return now - openedAt >= TAP_GUARD_MS;
}

/** The two things a library's permission has: what is allowed now, and a question to the system, put after `beforeAsk` (the keyboard down). */
export type LibraryPermissions<G extends string> = {
  getPermissionsAsync: (writeOnly: boolean, permissions: G[]) => Promise<Permission>;
  requestPermissionsAsync: (writeOnly: boolean, permissions: G[]) => Promise<Permission>;
};

/**
 * The roll's permission side over a photo library. `access` only reads (`getPermissionsAsync`); only `ask` asks the system
 * (`requestPermissionsAsync`), and the sheet calls it only when the person chooses Recent photos.
 */
export function libraryPermissions<G extends string>(
  library: () => LibraryPermissions<G>,
  granular: readonly G[],
  beforeAsk: () => Promise<void>,
): Pick<RollSource, "access" | "ask"> {
  return {
    access: async () => accessFrom(await library().getPermissionsAsync(false, [...granular])),
    ask: async () => {
      await beforeAsk();
      return accessFrom(await library().requestPermissionsAsync(false, [...granular]));
    },
  };
}
