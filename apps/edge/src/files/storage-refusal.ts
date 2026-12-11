// The one refusal a storage path ends in (Drive spec 5.3; the apps spec, rule 18). Each desk used to turn the backend's codes and its own verdicts into its own surface's words, so
// the same full Drive read four ways and every new desk added a fifth. `refusalOf` is now the only place a backend code, a desk's verdict or a place's state becomes a
// refusal, and three adapters carry it to a surface: `frameCode` (a client frame family's code, unchanged), `appError` (what an app catches) and `commandError` (the words your
// Sylo's tools answer with). A refusal holds a code and numbers, never a name, an id, a key or a word of the person's.

import { MAX_FILE_BYTES } from "@sylo/protocol/client/files";
import { SyloError } from "../hub-apps/sandbox.ts";

/** Why a storage call was refused, as every surface reads it. */
export type StorageRefusal =
  /** The Drive has no room (`drive`), or the app has used all the room it may (`app`). */
  | { readonly code: "drive_full"; readonly where: "drive" | "app" }
  /** One item is past its limit, in bytes: the item's own, never a Drive total. */
  | { readonly code: "too_large"; readonly limit: number }
  | { readonly code: "not_found" }
  /** Too many at once; the whole seconds to wait, 1 to 86400, when known. */
  | { readonly code: "rate_limited"; readonly retryAfter?: number }
  /** Not now: the place is `away`, the backend or the keys cannot be reached, or the place is failing. */
  | { readonly code: "unavailable"; readonly why: "away" | "unreachable" | "no_keys" | "failing" };

/** What a refusal is made from: the backend's codes, the desks' verdicts and a place's states. Anything else the backend says is `unavailable`. */
export const REFUSAL_CAUSES = [
  // The backend's codes (backend API, rule 79 and the changeset refusals), and a Pod's own full disk.
  "quota_exceeded",
  "disk_full",
  "too_large",
  "not_found",
  "rate_limited",
  // The desks' verdicts: the Files' (`full`, `task_cap`, `waiting_full`, `too_big`, `unavailable`, `no_keys`) and the app's room.
  "full",
  "task_cap",
  "app_room",
  "waiting_full",
  "too_big",
  "unavailable",
  "no_keys",
  // A place's states (the places list).
  "away",
  "failing",
] as const;
export type RefusalCause = (typeof REFUSAL_CAUSES)[number];

/** What a cause cannot say by itself: the limit of an item that is too large, and the wait of a rate limit. */
export interface RefusalDetail {
  readonly limit?: number;
  readonly retryAfter?: number;
}

const WAIT_MAX = 86_400;

function wholeSeconds(seconds: number | undefined): number | undefined {
  return seconds === undefined || !Number.isFinite(seconds) ? undefined : Math.min(WAIT_MAX, Math.max(1, Math.ceil(seconds)));
}

/**
 * The refusal for a cause. A full Drive is never `unavailable` and an away place never full (N1): `quota_exceeded`, `disk_full` and `full` are `drive_full` of the Drive, `task_cap`
 * and `app_room` are `drive_full` of the app, `away` and `failing` are `unavailable`. A task's cap is the app's own room; the count of puts in a call or a day is a rate limit
 * the caller names with `rate_limited`. A cause this does not know is `unavailable`, as a backend code the edge does not act on has always been.
 */
export function refusalOf(cause: string, detail: RefusalDetail = {}): StorageRefusal {
  switch (cause) {
    case "quota_exceeded":
    case "disk_full":
    case "full":
      return { code: "drive_full", where: "drive" };
    case "task_cap":
    case "app_room":
      return { code: "drive_full", where: "app" };
    case "too_large":
    case "too_big":
      return { code: "too_large", limit: detail.limit ?? MAX_FILE_BYTES };
    case "not_found":
      return { code: "not_found" };
    case "rate_limited": {
      const retryAfter = wholeSeconds(detail.retryAfter);
      return retryAfter === undefined ? { code: "rate_limited" } : { code: "rate_limited", retryAfter };
    }
    case "away":
      return { code: "unavailable", why: "away" };
    case "failing":
      return { code: "unavailable", why: "failing" };
    case "no_keys":
    case "waiting_full":
      return { code: "unavailable", why: "no_keys" };
    default:
      return { code: "unavailable", why: "unreachable" };
  }
}

/** The client frame families that carry a storage refusal, each with the code it has always had (no client protocol change). */
export const FRAME_FAMILIES = ["files", "attachments", "pictures", "imports", "details"] as const;
export type FrameFamily = (typeof FRAME_FAMILIES)[number];

// What each family says for each refusal: the one code of its own list (packages/protocol/src/client: fileCodes, attachCodes, pictureRefusals, importCodes, detailCodes).
const FRAME_CODES = {
  files: { drive_full: "full", too_large: "unavailable", not_found: "not_found", rate_limited: "busy", no_keys: "no_keys", other: "unavailable" },
  attachments: { drive_full: "quota", too_large: "too_big", not_found: "refused", rate_limited: "busy", no_keys: "no_keys", other: "unavailable" },
  pictures: { drive_full: "full", too_large: "invalid", not_found: "no_page", rate_limited: "busy", no_keys: "no_keys", other: "busy" },
  imports: { drive_full: "full", too_large: "too_large", not_found: "refused", rate_limited: "busy", no_keys: "no_keys", other: "unavailable" },
  details: { drive_full: "full", too_large: "invalid", not_found: "unknown", rate_limited: "busy", no_keys: "no_keys", other: "unavailable" },
} as const satisfies Record<FrameFamily, Record<string, string>>;

type FrameCodeOf<F extends FrameFamily> = (typeof FRAME_CODES)[F][keyof (typeof FRAME_CODES)[F]];

/** The code a frame family answers a refusal with. */
export function frameCode<F extends FrameFamily>(family: F, refusal: StorageRefusal): FrameCodeOf<F> {
  const codes = FRAME_CODES[family];
  if (refusal.code === "unavailable") {
    return (refusal.why === "no_keys" ? codes.no_keys : codes.other) as FrameCodeOf<F>;
  }
  return codes[refusal.code] as FrameCodeOf<F>;
}

/**
 * What an app catches (the apps spec, rule 18): a `SyloError` whose `message` is exactly the code and, for a rate limit with a known wait, ` retry_after=N`, as before. Beside
 * it the host sets own properties the app reads: `code`, `retryAfter`, `where` (a full Drive or the app's own room) and `limit` (the one item's limit, for `too_large`). Never
 * a Drive total, never another app's use (N2).
 */
export function appError(refusal: StorageRefusal): SyloError {
  switch (refusal.code) {
    case "drive_full":
      return new SyloError("drive_full", undefined, { where: refusal.where });
    case "too_large":
      return new SyloError("too_large", undefined, { limit: refusal.limit });
    case "rate_limited":
      return new SyloError("rate_limited", refusal.retryAfter);
    case "not_found":
      return new SyloError("not_found");
    case "unavailable":
      return new SyloError("unavailable");
  }
}

/** What a tool is answered with: the code, the words and, where one helps, a hint (the commands spec, rule 29). */
export interface ToolRefusal {
  readonly code: string;
  readonly message: string;
  readonly hint?: string;
}

/** The size of an item's limit in words a person reads: whole mebibytes where it is one, else kilobytes. */
function sizeWords(bytes: number): string {
  const mib = 1_048_576;
  if (bytes >= mib) {
    return `${Math.round((bytes / mib) * 10) / 10} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

/**
 * The words your Sylo's tools answer a refusal with. A full Drive is `drive_full` and says so; a count limit keeps `limit_reached` and is not made here. `app` names the app that
 * has used all its room (a catalogue name); `hint` replaces the default for a surface that has something more to say.
 */
export function commandError(refusal: StorageRefusal, options: { readonly app?: string; readonly hint?: string } = {}): ToolRefusal {
  const hint = options.hint === undefined ? {} : { hint: options.hint };
  switch (refusal.code) {
    case "drive_full":
      return refusal.where === "drive"
        ? { code: "drive_full", message: "The person's Drive is full.", ...hint }
        : { code: "drive_full", message: `${options.app ?? "That app"} has used all the room it may.`, ...hint };
    case "too_large":
      return { code: "limit_reached", message: `That is too big to keep (${sizeWords(refusal.limit)} at most).`, ...hint };
    case "not_found":
      return { code: "not_found", message: "That is not there.", ...hint };
    case "rate_limited":
      return { code: "limit_reached", message: "Too many at once.", ...hint };
    case "unavailable":
      return { code: "unavailable", message: "The person's Drive can't be reached right now.", ...hint };
  }
}
