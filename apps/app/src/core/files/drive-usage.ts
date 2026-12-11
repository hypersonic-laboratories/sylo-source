// What the person's Drive holds, split for the usage breakdown: five parts that add up to the bytes used, a line for each app
// that keeps something and, on a Pod, the places the room comes from. Numbers and an app id only; the names of things come from the screens.
// The breakdown's wire shape belongs to @sylo/protocol (the usage-breakdown backend defines it): no Sylo sends it yet, so today this reads whatever extra fields
// a `usage` event carries and finds none. When the protocol's type lands, these readers give way to it.
//
//   readBreakdown(frame, used)   // the parts and apps a `usage` answer carries, made to add up, or undefined when it carries none (an older Sylo)
//   roomOf(used, limit)          // "ok" | "near" (from nine tenths) | "full"
//
// The shapes are the frame's (`parts`, `apps`), so a reading is passed through as it came.
import type { StorageOverage, Usage } from "@sylo/protocol/client/files";

/** The five parts of the bar, in the order it is drawn. */
export const DRIVE_CLASSES = ["files", "photos", "apps", "memory", "other"] as const;
export type DriveClass = (typeof DRIVE_CLASSES)[number];

export type DrivePart = { class: DriveClass; bytes: number };
/** One app's line: the bytes of its files, the bytes of its saved items and settings, and how many items it keeps. */
export type DriveAppLine = { app: string; files: number; data: number; count: number };
/**
 * Where the room is: the disk a Pod gives, the Sylo cloud, or a bucket the person gave their computer (`s3`). `capacity` is what the place gives, never what it
 * has. `leaving`: a bucket being removed, whose `used` is what is still left to move.
 */
export type DrivePlace = {
  id: string;
  kind: "disk" | "cloud" | "s3";
  role: "store" | "backup";
  used: number;
  capacity: number;
  state: "ready" | "away" | "leaving";
  name?: string;
};

export type DriveBreakdown = { parts: readonly DrivePart[]; apps: readonly DriveAppLine[]; places?: readonly DrivePlace[] };
/** The storage as the screens read it: `used` and `limit` always, the breakdown when your Sylo sent one. */
export type DriveUsage = Usage & Partial<DriveBreakdown> & { overage?: StorageOverage; docsInDrive?: true; trash?: number };

export type Room = "ok" | "near" | "full";

/** From this share of the room the Drive is nearly full. */
export const NEARLY_FULL = 0.9;

export function roomOf(used: number, limit: number): Room {
  if (limit <= 0 || used >= limit) {
    return used > 0 ? "full" : "ok";
  }
  return used / limit >= NEARLY_FULL ? "near" : "ok";
}

const isBytes = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const isClass = (c: unknown): c is DriveClass => DRIVE_CLASSES.some((k) => k === c);

/** The five parts of a frame's `parts`, each class once (a repeat adds), or undefined when it holds no list. */
function readParts(raw: unknown): Map<DriveClass, number> | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const bytes = new Map<DriveClass, number>();
  for (const part of raw as unknown[]) {
    const { class: cls, bytes: n } = (part ?? {}) as { class?: unknown; bytes?: unknown };
    if (isClass(cls) && isBytes(n)) {
      bytes.set(cls, (bytes.get(cls) ?? 0) + n);
    }
  }
  return bytes;
}

function readApps(raw: unknown): DriveAppLine[] {
  const apps: DriveAppLine[] = [];
  for (const line of Array.isArray(raw) ? (raw as unknown[]) : []) {
    const { app, files, data, count } = (line ?? {}) as Partial<Record<keyof DriveAppLine, unknown>>;
    if (typeof app === "string" && app !== "" && isBytes(files) && isBytes(data) && isBytes(count)) {
      apps.push({ app, files, data, count });
    }
  }
  return apps.sort((a, b) => appTotal(b) - appTotal(a));
}

function readPlace(entry: unknown): DrivePlace | undefined {
  const p = (entry ?? {}) as Partial<Record<keyof DrivePlace, unknown>>;
  const known =
    typeof p.id === "string" &&
    (p.kind === "disk" || p.kind === "cloud" || p.kind === "s3") &&
    (p.role === "store" || p.role === "backup") &&
    (p.state === "ready" || p.state === "away" || p.state === "leaving");
  if (!known || !isBytes(p.used) || !isBytes(p.capacity)) {
    return undefined;
  }
  return {
    id: p.id as string,
    kind: p.kind as DrivePlace["kind"],
    role: p.role as DrivePlace["role"],
    state: p.state as DrivePlace["state"],
    used: p.used,
    capacity: p.capacity,
    ...(typeof p.name === "string" ? { name: p.name } : {}),
  };
}

function readPlaces(raw: unknown): DrivePlace[] | undefined {
  const places = (Array.isArray(raw) ? (raw as unknown[]) : []).map(readPlace).filter((p) => p !== undefined);
  return places.length > 0 ? places : undefined;
}

/**
 * The parts and apps of a `usage` answer, as the bar draws them: five parts in order that add up to `used`. A gap between what the parts name and `used` is
 * Other (the frame's own rule), so a bar never claims more or less than the number beside it; parts that name more than `used` cannot be drawn, and are
 * dropped with the apps (the screens then show the one bar).
 */
export function readBreakdown(raw: { parts?: unknown; apps?: unknown; places?: unknown }, used: number): DriveBreakdown | undefined {
  const bytes = readParts(raw.parts);
  const named = [...(bytes?.values() ?? [])].reduce((a, b) => a + b, 0);
  if (!bytes || named > used) {
    return undefined;
  }
  bytes.set("other", (bytes.get("other") ?? 0) + (used - named));
  const places = readPlaces(raw.places);
  return { parts: DRIVE_CLASSES.map((cls) => ({ class: cls, bytes: bytes.get(cls) ?? 0 })), apps: readApps(raw.apps), ...(places ? { places } : {}) };
}

/** The storage kept past the plan, from a frame's `overage` (rule 780), or undefined when it carries none or one that is not whole numbers and a flag. */
export function readOverage(raw: unknown): StorageOverage | undefined {
  const o = (raw ?? {}) as Partial<Record<keyof StorageOverage, unknown>>;
  return isBytes(o.bytes) && o.bytes > 0 && isBytes(o.monthly) && isBytes(o.balance) && typeof o.held === "boolean"
    ? { bytes: o.bytes, monthly: o.monthly, balance: o.balance, held: o.held }
    : undefined;
}

/** A `usage` answer with what it carries of the breakdown: `base` and, when the frame had parts, the parts and apps made to add up, and any storage kept past the plan. */
export function withBreakdown(base: Usage & { trash?: number }, frame: object): DriveUsage {
  const breakdown = readBreakdown(frame as { parts?: unknown; apps?: unknown; places?: unknown }, base.used);
  const overage = readOverage((frame as { overage?: unknown }).overage);
  // From a Sylo whose documents are held in the Drive (`docs_in_drive`, rule 430): the count of items is no limit, so the bar alone speaks.
  const docsInDrive = (frame as { docsInDrive?: unknown }).docsInDrive === true;
  return { ...base, ...(breakdown ?? {}), ...(overage ? { overage } : {}), ...(docsInDrive ? { docsInDrive: true as const } : {}) };
}

/** The bytes of the apps' lines, files and data together. */
export const appTotal = (line: DriveAppLine): number => line.files + line.data;
