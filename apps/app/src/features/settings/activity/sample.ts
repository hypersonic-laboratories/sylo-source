/**
 * The sample-data build's Activity log: fourteen events over three days, each action once, the person's and the Sylo's, one declined and one that
 * didn't work. Times hang off `now` (the clock the app reads, so `?at=9:41` pins them) and never fall after it. Held by this file as plain data and
 * paged as the Sylo would page it (`samplePage`), so the screen's "Load older" runs for real in the sample build.
 */
import { dayAt } from "../../things/time";

import type { ActivityEntry, AuditEvent } from "./model";

const SAMPLE_DEVICE = "d7f3a9c14b2e";
const OTHER_DEVICE = "9be0c5a2f811";

/** The sample build's own device list, as the device list gives it: this device and one other, by their ids above. */
export const SAMPLE_KNOWN_DEVICES = [
  { id: SAMPLE_DEVICE, name: "iPhone 17 Pro", isThis: true },
  { id: OTHER_DEVICE, name: "MacBook Air", isThis: false },
] as const;

/** [days ago, hour, minute, event]: newest first. A time today is clamped to a little before `now`. */
const TABLE: readonly (readonly [number, number, number, Omit<AuditEvent, "at">])[] = [
  [0, 9, 20, { actor: "sylo", action: "vault.use", kind: "login", site: "github.com", item: "lg_8f2a", outcome: "done" }],
  [0, 8, 52, { actor: "sylo", action: "sylo.edit", kind: "note", item: "nt_41c9", outcome: "done" }],
  [0, 8, 5, { actor: "person", action: "autonomy.set", level: "proactive", device: SAMPLE_DEVICE, outcome: "done" }],
  [0, 7, 31, { actor: "person", action: "vault.add", kind: "login", item: "lg_a07d", device: SAMPLE_DEVICE, outcome: "done" }],
  [1, 18, 12, { actor: "sylo", action: "vault.use", kind: "login", site: "news.ycombinator.com", item: "lg_c3b1", outcome: "refused" }],
  [1, 15, 40, { actor: "sylo", action: "sylo.edit", kind: "page", item: "pg_5e0a", outcome: "done" }],
  [1, 11, 3, { actor: "person", action: "vault.edit", kind: "login", item: "lg_a07d", device: OTHER_DEVICE, outcome: "done" }],
  [1, 9, 47, { actor: "sylo", action: "sylo.edit", kind: "todo", item: "td_92f4", outcome: "done" }],
  [1, 9, 10, { actor: "sylo", action: "vault.use", kind: "login", site: "airline.example", item: "lg_d6e8", outcome: "failed" }],
  [2, 20, 25, { actor: "person", action: "vault.delete", kind: "card", item: "cd_17ab", device: SAMPLE_DEVICE, outcome: "done" }],
  [2, 17, 8, { actor: "sylo", action: "sylo.edit", kind: "routine", item: "rt_3d20", outcome: "done" }],
  [2, 13, 55, { actor: "person", action: "vault.add", kind: "card", item: "cd_17ab", device: SAMPLE_DEVICE, outcome: "done" }],
  [2, 10, 30, { actor: "sylo", action: "sylo.edit", kind: "idea", item: "id_6b71", outcome: "done" }],
  [2, 9, 2, { actor: "person", action: "autonomy.set", level: "conservative", device: OTHER_DEVICE, outcome: "done" }],
];

/** The sample log, newest first, numbered as a log is (the oldest is 1). */
export function sampleActivity(now: number): ActivityEntry[] {
  return TABLE.map(([ago, hour, minute, event], index): ActivityEntry => {
    const when = dayAt(now, -ago, hour, minute);
    const at = ago === 0 ? Math.min(when, now - (index + 1) * 60_000) : when;
    return { seq: TABLE.length - index, event: { at, ...event } as AuditEvent };
  });
}

/** A page of `all` (newest first), as the Sylo answers `activity_list`: the events below `before`, at most `limit`. */
export function samplePage(all: readonly ActivityEntry[], before: number | undefined, limit: number): { events: ActivityEntry[]; more: boolean } {
  const below = before === undefined ? [...all] : all.filter((entry) => entry.seq < before);
  return { events: below.slice(0, limit), more: below.length > limit };
}
