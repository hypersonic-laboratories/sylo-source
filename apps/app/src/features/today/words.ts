/**
 * Today's words: the greeting, the date, the pod line beside the chip, and a look's label in the future
 * tense. The hero's sentences are ./hero.ts's. Full sentences per case, so each can become one ICU message.
 */
import { t } from "@lingui/core/macro";

import { i18n } from "@/i18n";
import type { PresenceSnapshot } from "@/presence";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * "Good morning." from 5 AM, "Good afternoon." from noon, "Good evening." from 6 PM until 5 AM.
 * Never "Good night": night words sit next to sleep, and sleep is only ever said of a sealed pod,
 * so a late night is still the evening.
 */
export function greeting(now: number): string {
  const h = new Date(now).getHours();
  return h >= 5 && h < 12 ? t`Good morning.` : h >= 12 && h < 18 ? t`Good afternoon.` : t`Good evening.`;
}

/** "Saturday, October 3". */
export function dateLine(now: number): string {
  // English is plain words so every platform prints the same; any other language is written the way it writes a date
  if (i18n.locale !== "en") return i18n.date(now, { weekday: "long", month: "long", day: "numeric" });
  const d = new Date(now);
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** A look still to come, in the future tense: "Checked aircanada.com" → "Check aircanada.com". */
export function ahead(label: string): string {
  return label
    .replace(/^Checked /, "Check ")
    .replace(/^Compared /, "Compare ")
    .replace(/^Read /, "Read ");
}

/**
 * The hero's pod line, beside the chip: where Sylo is, from the presence store (never guessed).
 * The order: sealed beats offline (the lock is on the chip), offline beats the rest (from
 * here it can't be known; and offline is never asleep).
 */
export function podLine(s: Pick<PresenceSnapshot, "podState" | "isOffline">): string {
  if (s.podState === "sealed") return t`Sealed`;
  if (s.podState === "sealing") return t`Sealing…`;
  if (s.isOffline) return t`Offline`;
  switch (s.podState) {
    case "working":
      return t`Working`;
    case "unsealing":
      return t`Waking up…`;
    case "unreachable":
      return t`Can’t reach me right now`;
    default:
      return t`Ready`;
  }
}
