// What the person's Drive is made of (client protocol, rule 780): the bytes it counts split five ways for the usage bar, and one line for each app. Pure
// arithmetic over numbers the object already holds, so a part can never name a thing kept: a class, an app id and bytes.
//
// Nothing here is kept as a counter. Each part is read from rows that already say what they hold (a file's row, a document's row, an app's row) or from the
// backend's own count of a scope or a kind of record, so a retry, an overwrite or a delete cannot leave a part wrong: the row is what changed, and the part
// is read from it. What no part claims is `other`, so the five always add up to what Drive counts.
import { DRIVE_CLASSES, type DriveAppUsage, type DrivePart, MAX_USAGE_APPS } from "@sylo/protocol/client/drive";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { hubAppOf } from "../hub-apps/caps.ts";

/** The class a stored thing's media puts it in: a picture or a video is Photos and video, any other is Files. */
export type MediaClass = "files" | "photos";

/** The class of a media type (`image/*` and `video/*` are Photos and video). */
export function classOfMedia(media: string): MediaClass {
  return /^(image|video)\//iu.test(media) ? "photos" : "files";
}

/** Every other kind of record this store writes, which `other` holds: the conversation, runs, feeds, receipts, the file records and the rest. */
export const OTHER_KINDS = [
  "message",
  "erasure",
  "run",
  "mail",
  "checkpoint",
  "profile",
  "keeping",
  "autonomy",
  "stickers",
  "todos",
  "feed-post",
  "feed-state",
  "feed-media",
  "idea",
  "idea-state",
  "apps",
  "voice-clip",
  "work-row",
  "activity-event",
  "client-log",
  "receipt",
  "artifact",
  "artifact-body",
  "attachment",
  "reaction",
  "sylo-reaction",
  "thread",
  "file",
] as const;

/**
 * The Hub app whose call started a task, from the task's source, which the edge sets from the installed app's id and nothing the task says can change (`a-` and
 * the id; the apps spec, rule 18): every kind of storage the task makes (files, documents, pictures, clips) is that app's in the Drive's bar, whoever's chat it
 * came from. An id the Hub never gives an app names none. It is `hubAppOf`, the one answer for the caps, the Sparks and every desk, so no kind of use can be left to the person by one that forgot to ask.
 */
export function driveAppOf(source: WorkSource | undefined): string | undefined {
  return hubAppOf(source);
}

/** What each part claims before they are fitted to what Drive counts. */
export interface PartClaims {
  readonly files: number;
  readonly photos: number;
  readonly apps: number;
  readonly memory: number;
}

/**
 * The five parts of `used`, in the bar's order. Each part takes what it claims, at most what is left, and `other` takes the rest, so the parts add up to
 * `used` whatever the claims are: a claim past `used` (a row the backend does not count yet, a delete it has not heard of) is cut, never added.
 */
export function driveParts(used: number, claims: PartClaims): DrivePart[] {
  const whole = (bytes: number): number => (Number.isFinite(bytes) ? Math.max(0, Math.trunc(bytes)) : 0);
  let left = whole(used);
  const take = (claim: number): number => {
    const bytes = Math.min(left, whole(claim));
    left -= bytes;
    return bytes;
  };
  const taken = { files: take(claims.files), photos: take(claims.photos), apps: take(claims.apps), memory: take(claims.memory) };
  return DRIVE_CLASSES.map((name) => ({ class: name, bytes: name === "other" ? left : taken[name] }));
}

/** One app's row: the bytes of the files, documents and pictures its tasks kept, the bytes of its saved items and settings (its `app-kv` records), and how many items. */
export interface AppRow {
  readonly app: string;
  readonly files: number;
  readonly data: number;
  readonly count: number;
}

/**
 * The apps' rows with what their saved items keep (`sylo.kv`) added: the bytes of the app's `app-kv` records are its `data`, and each item is one of its count. An
 * app that keeps only saved items gets a row of its own. Read from the records' own rows, so a remove or an overwrite cannot leave it wrong.
 */
export function withAppData(rows: readonly AppRow[], data: readonly { readonly app: string; readonly bytes: number; readonly count: number }[]): AppRow[] {
  const merged = new Map(rows.map((row) => [row.app, row]));
  for (const each of data) {
    const row = merged.get(each.app) ?? { app: each.app, files: 0, data: 0, count: 0 };
    merged.set(each.app, { ...row, data: row.data + each.bytes, count: row.count + each.count });
  }
  return [...merged.values()];
}

/** One line for each app that keeps something, the largest first, at most `MAX_USAGE_APPS`. */
export function appLines(rows: readonly AppRow[]): DriveAppUsage[] {
  return rows
    .filter((row) => row.count > 0)
    .map((row) => ({ app: row.app, files: row.files, data: row.data, count: row.count }))
    .sort((a, b) => b.files + b.data - (a.files + a.data) || (a.app < b.app ? -1 : 1))
    .slice(0, MAX_USAGE_APPS);
}

/** The bytes every app holds together, those past the listed lines too. */
export function appsTotal(rows: readonly AppRow[]): number {
  return rows.reduce((sum, row) => sum + row.files + row.data, 0);
}
