/**
 * The made-up Unlock Log the sample-data build shows, and its dev states, in the shape the core gives (core/unlock-log: a snapshot of
 * entries and checks). Plain data: ./sample.ts hands it to the screen.
 *
 * The default is three days of a person's log: chats from this device and a Mac, a routine signed and released once, one entry shown as
 * suspect, and a release whose receipt hasn't been checked, as on a connection where your Sylo hasn't yet said where the key-release
 * service's record stands. Every state is one the core can give: with no head listed every release is unchecked, so the default log holds one.
 */
import { encodeBase64url } from "@sylo/protocol/base64url";

import type { LoggedIntent, LogItem, ReleaseCheck, Suspect, UnlockLogEntry } from "@/core/unlock-log/entries";
import type { ForkSigner, UnlockLogSnapshot } from "@/core/unlock-log/unlock-log-core";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const THIS = { kind: "this", id: "sample-device-this" } as const;
const MAC = { kind: "listed", id: "sample-device-mac", platform: "macos" } as const;
const ROUTINE = { id: "sample-routine-morning", title: "Morning brief" } as const;

/** A time of day on the day `daysAgo` days before `anchor`, on this device's clock. */
function on(anchor: number, daysAgo: number, hour: number, minute: number): number {
  const day = new Date(anchor);
  day.setDate(day.getDate() - daysAgo);
  day.setHours(hour, minute, 0, 0);
  return day.getTime();
}

export function permission(id: string, kind: string, device: LoggedIntent["device"], scopes: readonly string[], from: number, lasts: number): LoggedIntent {
  return {
    id,
    kind,
    device,
    scopes: scopes.map((scope) => ({ scope, epoch: 1 })),
    nbf: from,
    exp: from + lasts,
    ...(kind === "routine" ? { routine: ROUTINE } : {}),
  };
}

export function records(scope: string, kind: string, count: number): LogItem[] {
  return Array.from({ length: count }, (_, at) => ({ scope, kind, id: `sample-${kind}-${at + 1}`, version: at + 1 }));
}

/** An entry's own members, without what every entry has. */
type EventPart = UnlockLogEntry extends infer E ? (E extends unknown ? Omit<E, "seq" | "at" | "writer" | "suspect"> : never) : never;

/** The log's entries, written oldest first as they are appended and numbered from 1; the list reads them newest first. */
export class Writer {
  readonly entries: UnlockLogEntry[] = [];

  #add(at: number, writer: string, suspect: readonly Suspect[], event: EventPart): this {
    this.entries.push({ seq: this.entries.length + 1, at, writer, suspect, ...event } as UnlockLogEntry);
    return this;
  }

  signed(at: number, intent: LoggedIntent, suspect: readonly Suspect[] = []): this {
    return this.#add(at, "app", suspect, { kind: "intent", intent });
  }

  opened(at: number, under: LoggedIntent | undefined, items: readonly LogItem[], suspect: readonly Suspect[] = [], writer = "backend"): this {
    return this.#add(at, writer, suspect, {
      kind: "read",
      intent: under?.id ?? "sample-permission-unlogged",
      ...(under === undefined ? {} : { under }),
      items,
    });
  }

  changed(at: number, under: LoggedIntent, items: readonly LogItem[]): this {
    return this.#add(at, "backend", [], { kind: "write", intent: under.id, under, items });
  }

  released(at: number, under: LoggedIntent, seq: number, check: ReleaseCheck, suspect: readonly Suspect[] = []): this {
    const receipt = { id: `sample-receipt-${seq}`, seq, intent: under.id, scopes: under.scopes, due: at, at: at + 2000 };
    return this.#add(at + 4000, "service", suspect, { kind: "release", receipt, under, check });
  }

  /** An entry given as its event's own members: one that didn't open, or one whose body didn't read as it should. */
  other(at: number, event: EventPart, writer: string, suspect: readonly Suspect[]): this {
    return this.#add(at, writer, suspect, event);
  }

  newestFirst(): UnlockLogEntry[] {
    return [...this.entries].reverse();
  }
}

/** The latest 07:00 that has passed: the sample routine's last run. */
function lastMorning(now: number): number {
  const today = on(now, 0, 7, 0);
  return today <= now - MINUTE ? today : on(now, 1, 7, 0);
}

/** Three days of a person's log: chats from two devices, a routine signed and released once, and one read no logged permission covers. */
function threeDays(now: number, options: { readonly isChecked: boolean }): Writer {
  const ran = lastMorning(now);
  const log = new Writer();
  const first = permission("sample-permission-01", "session", THIS, ["conversation", "core"], on(ran, 2, 18, 20), 12 * HOUR);
  log.signed(first.nbf, first).opened(first.nbf + 3000, first, records("core", "memory", 3));
  const mac = permission("sample-permission-02", "session", MAC, ["conversation", "core"], on(ran, 2, 21, 5), 12 * HOUR);
  log.signed(mac.nbf, mac).opened(mac.nbf + 2000, mac, records("conversation", "message", 2));
  if (!options.isChecked) {
    log.opened(on(ran, 1, 3, 12), undefined, records("core", "memory", 2), ["unlogged-intent"]);
  }
  const evening = permission("sample-permission-03", "session", THIS, ["conversation", "core", "connectors"], on(ran, 1, 19, 30), 12 * HOUR);
  log
    .signed(evening.nbf, evening)
    .opened(evening.nbf + 2000, evening, [...records("core", "memory", 4), ...records("connectors", "account", 1)])
    .changed(evening.nbf + 95_000, evening, records("core", "memory", 1));
  const routine = permission("sample-permission-04", "routine", THIS, ["core", "connectors"], on(ran, 1, 19, 34), 400 * DAY);
  log.signed(routine.nbf, routine);
  log.released(ran, routine, 1, options.isChecked ? "verified" : "unchecked");
  log.opened(ran + 9000, routine, [...records("core", "memory", 5), ...records("connectors", "account", 1), { scope: "connectors", blob: "sample-file-1" }]);
  const lately = Math.max(ran + 10 * MINUTE, now - 9 * MINUTE);
  const today = permission("sample-permission-05", "session", THIS, ["conversation", "core"], lately, 12 * HOUR);
  log.signed(today.nbf, today).opened(today.nbf + 2000, today, records("core", "memory", 4));
  return log;
}

function ready(now: number, log: Writer, releases: UnlockLogSnapshot["checks"]["releases"]): UnlockLogSnapshot {
  return {
    status: "ready",
    entries: log.newestFirst(),
    checks: { chain: { ok: true, seq: log.entries.length }, releases },
    readAt: now,
  };
}

const UNKNOWN = { state: "unknown", restarts: [] } as const;

/** A log refused because a checkpoint one of its entries carries disagrees with it. */
function forked(now: number, pin: ForkSigner): UnlockLogSnapshot {
  const hash = (first: number) => encodeBase64url(Uint8Array.from({ length: 32 }, (_, at) => (first + at * 37) & 0xff));
  const chain = { ok: false, code: "log_fork", fork: { seq: 4, held: hash(11), served: hash(142), pin } } as const;
  return { status: "ready", entries: [], checks: { chain, releases: UNKNOWN }, readAt: now };
}

/** The sample log for a dev state, or the default one. */
export function sampleLog(fixture: string | undefined, now: number): UnlockLogSnapshot {
  const since = on(now, 30, 9, 0);
  const matched = { state: "matched", since, head: { seq: 1, id: "sample-receipt-1" }, restarts: [] } as const;
  switch (fixture) {
    case "checked":
      return ready(now, threeDays(now, { isChecked: true }), matched);
    case "suspects":
      return ready(now, everySuspect(now), UNKNOWN);
    case "long":
      return ready(now, manyDays(now), { state: "none", since, restarts: [] });
    case "empty":
      return ready(now, new Writer(), { state: "none", since, restarts: [] });
    case "reading":
      return { status: "reading", entries: [], checks: { releases: UNKNOWN } };
    case "unavailable":
      return { status: "unavailable", entries: [], checks: { releases: UNKNOWN } };
    case "offline":
      return { status: "idle", failure: "unreachable", entries: [], checks: { releases: UNKNOWN } };
    case "unreachable":
      return { ...ready(now - 25 * MINUTE, threeDays(now - 25 * MINUTE, { isChecked: false }), UNKNOWN), failure: "unreachable" };
    case "fork":
      return forked(now, {
        entry: 9,
        key: "sample-key-1",
        device: { kind: "unlisted" },
        unlisted: { seq: 3, at: on(now, 6, 18, 20) },
        isDeviceRemoved: true,
        canSetAside: true,
      });
    case "fork-listed":
      return forked(now, { entry: 9, key: "sample-key-2", device: MAC, isDeviceRemoved: false, canSetAside: false });
    case "missing":
      return ready(now, releasesOf(now, ["verified", undefined, "unlinked"]), {
        state: "missing",
        since,
        head: { seq: 3, id: "sample-receipt-3" },
        missing: [2],
        restarts: [],
      });
    case "broken":
      return ready(now, releasesOf(now, ["verified", { code: "bad_signature" }]), { state: "broken", since, code: "bad_signature", restarts: [] });
    case "restart": {
      const again = on(now, 1, 14, 0);
      return ready(now, releasesOf(now, ["before-restart", "verified"]), {
        state: "matched",
        since: again,
        head: { seq: 1, id: "sample-receipt-2" },
        restarts: [{ since: again, before: since, matched: { seq: 1, id: "sample-receipt-1" } }],
      });
    }
    default:
      return ready(now, threeDays(now, { isChecked: false }), UNKNOWN);
  }
}

/** A routine signed and released on the mornings before now: one release per check given, oldest first; `undefined` is a release the log lacks. */
function releasesOf(now: number, checks: readonly (ReleaseCheck | undefined)[]): Writer {
  const ran = lastMorning(now);
  const log = new Writer();
  const routine = permission("sample-permission-04", "routine", THIS, ["core", "connectors"], on(ran, checks.length, 19, 34), 400 * DAY);
  log.signed(routine.nbf, routine);
  checks.forEach((check, at) => {
    if (check !== undefined) {
      const day = on(ran, checks.length - 1 - at, 7, 0);
      log.released(day, routine, at + 1, check).opened(day + 9000, routine, records("core", "memory", 3));
    }
  });
  return log;
}

/** An entry of each kind this device shows as suspect, on one day. */
function everySuspect(now: number): Writer {
  const start = Math.min(on(now, 0, 9, 0), now - 20 * MINUTE);
  const log = new Writer();
  const session = permission("sample-permission-01", "session", THIS, ["conversation", "core"], start, 12 * HOUR);
  log.signed(start, session);
  log.opened(start + MINUTE, session, records("core", "memory", 1), ["writer"], "service");
  log.signed(start + 2 * MINUTE, permission("sample-permission-02", "session", { kind: "unlisted" }, ["core"], start, HOUR), ["unauthenticated"]);
  log.other(start + 3 * MINUTE, { kind: "unopened", code: "open_failed" }, "app", ["unopened"]);
  log.signed(start + 4 * MINUTE, permission("sample-permission-03", "sub", THIS, ["files"], start, HOUR), ["pin-unsigned"]);
  log.opened(start + 5 * MINUTE, session, records("core", "memory", 1), ["repeated"]);
  log.opened(start + 6 * MINUTE, undefined, records("core", "memory", 2), ["unlogged-intent"]);
  log.other(start + 7 * MINUTE, { kind: "intent" }, "app", ["undecodable"]);
  log.other(start + 8 * MINUTE, { kind: "release", check: "unchecked" }, "service", ["undecodable"]);
  log.other(start + 9 * MINUTE, { kind: "other", event: "rewrap" }, "backend", ["unknown-event"]);
  return log;
}

/** Ten days of chats, 180 entries: enough to page through. */
function manyDays(now: number): Writer {
  const log = new Writer();
  for (let turn = 89; turn >= 0; turn -= 1) {
    const from = now - turn * 160 * MINUTE - 5 * MINUTE;
    const session = permission(`sample-permission-${90 - turn}`, "session", turn % 4 === 0 ? MAC : THIS, ["conversation", "core"], from, 12 * HOUR);
    log.signed(from, session).opened(from + 2000, session, records("core", "memory", (turn % 5) + 1));
  }
  return log;
}
