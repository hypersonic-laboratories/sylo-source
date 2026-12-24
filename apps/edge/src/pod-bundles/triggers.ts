// When a pod app's server functions run without a screen asking (spec A.2.4; apps spec rule 27). While a client connection is open the object's alarm runs each schedule entry when it is
// due (`AppSchedules`). While every device is closed they run only as routines the person signed: `routineTimes` maps an entry to the times a routine intent carries, and
// a device signs them from the grant sheet, never a card in the thread. Nothing here runs a function: `AppRuns.start` is the one place a run begins.
import type { AppManifest } from "@sylo/bundle/manifest";
import { clockMinutes, intervalMinutes, routineTimes, type ScheduleEntry } from "@sylo/bundle/schedule";
import type { AppRuns } from "./runs.ts";

const MINUTE = 60_000;
const DAY_MS = 86_400_000;
/** The most runs of one app a day while a connection is open, and the least gap an interval has. */
export const AWAKE_RUNS_A_DAY = 96;
/** The most apps one alarm tick starts; the rest wait for the next tick a minute on. */
export const MAX_STARTS_A_TICK = 2;

export { intervalMinutes, routineTimes };

/** The local clock of an instant in `tz`: minutes after midnight and the ISO weekday. */
function localClock(at: number, tz: string): { readonly minute: number; readonly day: number } {
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit", weekday: "short" });
  const parts = Object.fromEntries(formatter.formatToParts(at).map((part) => [part.type, part.value]));
  return { minute: Number(parts.hour) * 60 + Number(parts.minute), day: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(parts.weekday ?? "") + 1 };
}

/**
 * The instants of an `at` entry's times around `now`, found from the local clock: each time of day, on each of the days from one back to eight ahead, kept when the local
 * clock there reads that time (a time a zone's change skips is not one) and the weekday is one the entry names.
 */
function occurrences(entry: ScheduleEntry, now: number, tz: string): number[] {
  if (!("at" in entry)) {
    return [];
  }
  const floor = now - (now % MINUTE);
  const here = localClock(floor, tz).minute;
  const out: number[] = [];
  for (const clock of entry.at) {
    const wanted = clockMinutes(clock);
    for (let day = -1; day <= 8; day += 1) {
      const at = floor + (((wanted - here + 1440) % 1440) + day * 1440) * MINUTE;
      const local = localClock(at, tz);
      if (local.minute === wanted && (entry.days === undefined || entry.days.includes(local.day))) {
        out.push(at);
      }
    }
  }
  return out.sort((a, b) => a - b);
}

/** Whether an entry is due: an interval since the app's last run of that function (or never run), or a scheduled time passed that no run covers. */
export function entryDue(entry: ScheduleEntry, last: number | undefined, now: number, tz: string): boolean {
  const minutes = intervalMinutes(entry);
  if (minutes !== undefined) {
    return last === undefined || now - last >= minutes * MINUTE;
  }
  const latest = occurrences(entry, now, tz)
    .filter((time) => time <= now && now - time < DAY_MS)
    .at(-1);
  return latest !== undefined && (last === undefined || last < latest);
}

/** The next instant an entry will be due, for the alarm. */
export function nextDue(entry: ScheduleEntry, last: number | undefined, now: number, tz: string): number {
  const minutes = intervalMinutes(entry);
  if (minutes !== undefined) {
    return last === undefined ? now : Math.max(now, last + minutes * MINUTE);
  }
  const next = occurrences(entry, now, tz).find((time) => time > now && (last === undefined || last < time));
  return next ?? now + DAY_MS;
}

export interface SchedulesHost {
  readonly runs: AppRuns;
  /** The installed apps that declare a schedule, with their manifests and what the person allowed them. */
  readonly apps: () => readonly { readonly id: string; readonly app: AppManifest["app"]; readonly granted: readonly string[] }[];
  readonly connected: () => boolean;
  readonly zone: () => string;
  readonly now: () => number;
  /** Asks the object for an alarm at a time. */
  readonly wakeAt: (at: number) => void;
}

/** The awake schedules: run on the object's alarm while a connection is open, and only for an app the person allowed `background`. */
export class AppSchedules {
  readonly #host: SchedulesHost;
  #cursor = 0;
  readonly #today = new Map<string, { day: number; count: number }>();

  constructor(host: SchedulesHost) {
    this.#host = host;
  }

  /** Runs what is due, and asks for the alarm of what comes next; nothing while no connection is open. */
  async tick(): Promise<void> {
    const host = this.#host;
    if (!host.connected()) {
      return;
    }
    const now = host.now();
    const zone = host.zone();
    // One read of the registry per tick (the host caches manifests by hash); the apps then start a few at a time, never all at once.
    const apps = host.apps().filter(({ granted, app }) => granted.includes("background") && (app.server?.schedule?.length ?? 0) > 0);
    const entries = apps.flatMap(({ id, app }) => (app.server?.schedule ?? []).map((entry) => ({ id, entry })));
    const first = apps.length === 0 ? 0 : this.#cursor % apps.length;
    let started = 0;
    let deferred = false;
    let visited = 0;
    for (; visited < apps.length; visited += 1) {
      const { id, app } = apps[(first + visited) % apps.length] as (typeof apps)[number];
      const due = (app.server?.schedule ?? []).filter((entry) => entryDue(entry, host.runs.lastRun(id, entry.run), now, zone));
      if (due.length === 0) {
        continue;
      }
      if (started >= MAX_STARTS_A_TICK) {
        deferred = true;
        break;
      }
      const ran = this.#startDue(id, due, now);
      if (ran) {
        started += 1;
        // A real turn of the event loop between apps, so one tick never holds the isolate.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    // The next tick starts with the app this one stopped at, so a long list is served in turn.
    this.#cursor = apps.length === 0 ? 0 : (first + visited) % apps.length;
    const times = entries.map(({ id, entry }) => nextDue(entry, host.runs.lastRun(id, entry.run) ?? now, now, zone));
    if (times.length > 0) {
      host.wakeAt(Math.max(deferred ? now : Math.min(...times), now + MINUTE));
    }
  }

  /** Starts due entries of one app while it has no run going (so in practice one) and day left; whether any started. */
  #startDue(id: string, due: readonly ScheduleEntry[], now: number): boolean {
    let ran = false;
    for (const entry of due) {
      // A run still going is skipped, not queued: the entry is due again at its next time.
      if (!this.#host.runs.busy(id) && this.#take(id, now)) {
        ran = true;
        void this.#host.runs.start({ app: id, fn: entry.run, who: { kind: "schedule", entry }, signal: AbortSignal.timeout(60_000) });
      }
    }
    return ran;
  }

  // The day's count of awake runs of one app.
  #take(app: string, now: number): boolean {
    const day = Math.floor(now / DAY_MS);
    const kept = this.#today.get(app);
    const count = kept?.day === day ? kept.count : 0;
    if (count >= AWAKE_RUNS_A_DAY) {
      return false;
    }
    this.#today.set(app, { day, count: count + 1 });
    return true;
  }
}
