// What the person's Drive holds, split for the usage bar (client protocol, rule 780): five parts that add up to the bytes used, and one line for each
// app that keeps something. Numbers and an app id only: never a name, a folder, a type or a word of anything kept.
import * as z from "zod";
import { MAX_ENTRY_ID, NAME } from "./apps.ts";

/** The minor that added `parts` and `apps` to `usage` (rule 780). */
export const DRIVE_USAGE_MINOR = 231;

/** The five parts of the bar, in the order it is drawn. */
export const DRIVE_CLASSES = ["files", "photos", "apps", "memory", "other"] as const;
export type DriveClass = (typeof DRIVE_CLASSES)[number];

/** The app id team data and `apps` lines carry for an app that is not listed in the Hub, so a developer's own app names nobody. */
export const DEV_APP = "dev";

/**
 * The kinds of record, under `core`, that are the person's memory and journal: what Sylo has noted, its pages and their pictures, the sources they came from,
 * the journal, with its items and period summaries, and what Sylo has learned of how to help. A fixed word each, never content. The backend adds up their bytes for `get_usage` (backend API spec,
 * rule 145), so the edge is told one number and no other kind's.
 */
export const MEMORY_KINDS = [
  "note",
  "page",
  "page-picture",
  "source",
  "source-body",
  "journal-entry",
  "journal-day",
  "journal-item",
  "journal-period",
  "brief",
  "know-how",
] as const;

/** The most apps a usage answer lists, the largest first; the Apps part still counts every app. */
export const MAX_USAGE_APPS = 50;

export const driveAppIdSchema = z.string().max(MAX_ENTRY_ID).regex(NAME);

/** One part of the bar: a class and its bytes. */
export const drivePartSchema = z.strictObject({ class: z.enum(DRIVE_CLASSES), bytes: z.int().min(0) });
/** One app's line: the bytes of its files, the bytes of its saved items and settings, and how many items it keeps. */
export const driveAppUsageSchema = z.strictObject({ app: driveAppIdSchema, files: z.int().min(0), data: z.int().min(0), count: z.int().min(0) });

/** The most places a usage answer lists. */
export const MAX_USAGE_PLACES = 8;

/**
 * One place the room comes from (the volumes of the Drive): a computer's disk, Sylo cloud or a bucket the person gave their computer (`s3`), whether it holds the one live copy (`store`, which adds room)
 * or copies (`backup`, which adds none and is shown beside the bar), how much it holds and gives, and whether it is there (`away`) or its files are being moved
 * out before it goes (`leaving`, a bucket the person is removing). `name` is the person's own word for it. Sent only to the person's own devices, and a bucket only
 * to one that speaks `drive_places`; a computer's Sylo sends them, the cloud none.
 */
export const drivePlaceSchema = z.strictObject({
  id: z.string().min(1).max(MAX_ENTRY_ID),
  kind: z.enum(["disk", "cloud", "s3"]),
  role: z.enum(["store", "backup"]),
  used: z.int().min(0),
  capacity: z.int().min(0),
  state: z.enum(["ready", "away", "leaving"]),
  name: z.string().min(1).max(80).exactOptional(),
});

export type DrivePart = z.infer<typeof drivePartSchema>;
export type DriveAppUsage = z.infer<typeof driveAppUsageSchema>;
export type DrivePlace = z.infer<typeof drivePlaceSchema>;

/**
 * Whether `parts` are the five classes once each, in the bar's order. The bytes adding up to `used` is checked by the frame, which has both.
 */
export function inBarOrder(parts: readonly DrivePart[]): boolean {
  return parts.length === DRIVE_CLASSES.length && parts.every((part, index) => part.class === DRIVE_CLASSES[index]);
}

/** The parts' bytes added. */
export function partsTotal(parts: readonly DrivePart[]): number {
  return parts.reduce((sum, part) => sum + part.bytes, 0);
}
