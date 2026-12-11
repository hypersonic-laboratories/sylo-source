/**
 * The sample-data build's reminders, for its dev states (`?reminders=`, ./dev.ts): what your Sylo would list for a person who had asked it for
 * a few. Never reachable from a signed-in build (./reminder-store.ts).
 */
import type { ListedReminder } from "@sylo/protocol/client/reminders";

import { deviceZone, wallIn } from "./reminders";

export const REMINDER_SETS = ["none", "one", "several", "wordless", "long", "away", "many"] as const;
export type ReminderSet = (typeof REMINDER_SETS)[number];

/** A reminder's id: `m-` and ten base32 characters, as your Sylo makes them. */
function mockId(n: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let x = n * 7919 + 104729;
  let out = "";
  for (let i = 0; i < 10; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out += alphabet[x % 32];
  }
  return `m-${out}`;
}

/** The moment `days` after today at `hour:minute` on the clock of `zone`: the day's start is found by its clock, so a change of the offset in between does not move it. */
function at(now: number, zone: string, days: number, hour: number, minute = 0): number {
  const here = wallIn(now, zone);
  let guess = now + days * 86_400_000 + ((hour - here.hour) * 60 + (minute - here.minute)) * 60_000;
  // a day is not always 24 hours: nudge by what the clock there still says
  for (let i = 0; i < 2; i++) {
    const wall = wallIn(guess, zone);
    guess += ((hour - wall.hour) * 60 + (minute - wall.minute)) * 60_000;
  }
  return guess;
}

/** The reminders of a dev state, relative to `now`, in the device's own zone (so "Today" reads as it would for the person). */
export function sampleReminders(set: ReminderSet, now: number): ListedReminder[] {
  const zone = deviceZone() ?? "UTC";
  const one = (n: number, when: number, text: string | undefined, repeat?: ListedReminder["repeat"], z = zone): ListedReminder => ({
    id: mockId(n),
    at: when,
    zone: z,
    ...(repeat === undefined ? null : { repeat }),
    ...(text === undefined ? null : { text }),
  });
  const here = (days: number, hour: number, minute = 0) => at(now, zone, days, hour, minute);
  switch (set) {
    case "none":
      return [];
    case "one":
      return [one(1, here(0, 18), "Call mom")];
    case "several":
      return [
        one(1, here(0, 18), "Call mom"),
        one(2, here(1, 9), "Send the lease to Sam", "daily"),
        one(3, here(3, 8, 30), "Take out the recycling", "weekly"),
        one(4, here(4, 9), "Standup notes", "weekdays"),
        one(5, here(12, 14, 15), "Renew the passport"),
      ];
    case "wordless":
      return [one(1, here(0, 18), undefined), one(2, here(1, 9), "Call mom")];
    case "long":
      return [
        one(1, here(0, 18, 45), "Ask the landlord whether the radiator repair covers the damp patch under the back bedroom window and when they can come"),
        one(2, here(1, 7, 5), "Pneumonoultramicroscopicsilicovolcanoconiosis-check-in-with-the-pharmacy-about-the-prescription", "daily"),
      ];
    case "away":
      return [
        one(1, at(now, "Asia/Tokyo", 0, 18), "Call mom", undefined, "Asia/Tokyo"),
        one(2, at(now, "America/Argentina/Buenos_Aires", 1, 9), "Check out of the hotel", "daily", "America/Argentina/Buenos_Aires"),
      ];
    case "many":
      return Array.from({ length: 12 }, (_, i) => one(i + 1, here(Math.floor(i / 2), 8 + i), `Reminder number ${i + 1}`));
  }
}
