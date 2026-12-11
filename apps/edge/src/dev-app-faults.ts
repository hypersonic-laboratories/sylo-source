// The developer route that makes a Hub app's next storage calls fail on demand (`POST /dev/app-faults`): on local and staging only, never production or a home, and only on the
// caller's own Sylo. It queues a refusal for an app (`hub-apps/faults.ts`) so a throwaway account, or the Hub's review, can see the app answer `drive_full`, `too_large`,
// `not_found`, `rate_limited` and `unavailable`. It writes nothing and touches no store.

import { MAX_FILE_BYTES } from "@sylo/protocol/client/files";
import { refusalOf, type StorageRefusal } from "./files/storage-refusal.ts";
import { isHubAppId } from "./hub-apps/caps.ts";
import { type AppFaults, MAX_FAULTS_PER_APP } from "./hub-apps/faults.ts";

/** The longest a request body may be. */
const BODY_MAX = 1024;

export type AppFaultAsk = { readonly app: string; readonly clear: true } | { readonly app: string; readonly refusal: StorageRefusal; readonly count: number };

export type AppFaultState = { readonly app: string; readonly pending: number };

const whole = (value: unknown, low: number, high: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= low && value <= high;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const CODES = ["drive_full", "too_large", "not_found", "rate_limited", "unavailable"] as const;
type Code = (typeof CODES)[number];

/** The one member besides `app`, `code` and `count` that a code takes, if any. */
function extraKey(code: Code): string | undefined {
  switch (code) {
    case "drive_full":
      return "where";
    case "too_large":
      return "limit";
    case "rate_limited":
      return "retryAfter";
    case "unavailable":
      return "why";
    case "not_found":
      return undefined;
  }
}

/**
 * What a `POST` asks, or `malformed`: `{"app": <Hub app id>, "clear": true}`, or `{"app": ..., "code": <one of the five>, "count": 1 to 50}` with, for `drive_full`, `where`
 * (`drive` or `app`, the default `drive`), for `too_large` a `limit` in bytes, for `rate_limited` a `retryAfter` in seconds and for `unavailable` a `why`.
 */
export function readAppFaultAsk(body: string): AppFaultAsk | "malformed" {
  if (body.length > BODY_MAX) {
    return "malformed";
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return "malformed";
  }
  if (!isRecord(value) || typeof value.app !== "string" || !isHubAppId(value.app)) {
    return "malformed";
  }
  const { app } = value;
  const keys = Object.keys(value);
  if (value.clear !== undefined) {
    return value.clear === true && keys.length === 2 ? { app, clear: true } : "malformed";
  }
  const code = CODES.find((each) => each === value.code);
  const count = value.count === undefined ? 1 : value.count;
  if (code === undefined || !whole(count, 1, MAX_FAULTS_PER_APP)) {
    return "malformed";
  }
  const extra = extraKey(code);
  const refusal = refusalFor(code, extra === undefined ? undefined : value[extra]);
  return refusal === undefined || keys.some((key) => key !== "app" && key !== "code" && key !== "count" && key !== extra)
    ? "malformed"
    : { app, refusal, count };
}

function refusalFor(code: Code, extra: unknown): StorageRefusal | undefined {
  switch (code) {
    case "drive_full":
      return driveFull(extra);
    case "too_large":
      return tooLarge(extra);
    case "not_found":
      return refusalOf("not_found");
    case "rate_limited":
      return rateLimited(extra);
    case "unavailable":
      return unavailable(extra);
  }
}

function tooLarge(limit: unknown): StorageRefusal | undefined {
  if (limit === undefined) {
    return refusalOf("too_large", { limit: MAX_FILE_BYTES });
  }
  return whole(limit, 0, 1_073_741_824) ? refusalOf("too_large", { limit }) : undefined;
}

function rateLimited(retryAfter: unknown): StorageRefusal | undefined {
  if (retryAfter === undefined) {
    return refusalOf("rate_limited");
  }
  return whole(retryAfter, 1, 86_400) ? refusalOf("rate_limited", { retryAfter }) : undefined;
}

function driveFull(where: unknown): StorageRefusal | undefined {
  if (where === undefined || where === "drive") {
    return refusalOf("full");
  }
  return where === "app" ? refusalOf("app_room") : undefined;
}

function unavailable(why: unknown): StorageRefusal | undefined {
  if (why === undefined || why === "unreachable") {
    return refusalOf("unavailable");
  }
  return why === "away" || why === "failing" || why === "no_keys" ? refusalOf(why) : undefined;
}

/** Queues or clears the app's faults; `full` when too many apps hold some. */
export function devAppFaults(ask: AppFaultAsk, faults: AppFaults): AppFaultState | "full" {
  if ("clear" in ask) {
    faults.clear(ask.app);
    return { app: ask.app, pending: 0 };
  }
  return faults.arm(ask.app, ask.refusal, ask.count) === "full" ? "full" : { app: ask.app, pending: faults.pending(ask.app) };
}
