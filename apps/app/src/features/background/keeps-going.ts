/**
 * The one line a task says while it holds a key of its own (client protocol, rule 1024): it keeps working while the person is away, until the
 * key ends or the task does. Pure, so the card and the tests read the same words.
 */
import { t } from "@lingui/core/macro";
import { dayWords } from "@/features/things/time";

/** `until`: when the task's key ends; `now`: this device's clock, for the year a date needs. */
export function keepsGoingWords(until: number, now: number): string {
  const when = dayWords(until, now);
  return t`Keeps going while you’re away, until ${when}`;
}
