// When the chat shows a time between messages, as a messages app does: over a conversation's first message, over one that comes
// STAMP_GAP or more after the one before it (iMessage's pause), and over the first message of each new clock hour (Slack's), so a busy
// stretch of messages minutes apart still has a time at least hourly. The words say the time the way you'd say it: "3:48 PM" today, "Yesterday 3:48 PM",
// "Thursday 3:48 PM" within the week, "Oct 9 at 3:47 PM" before that, with the year when it isn't this one.
import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import { edgesOf } from "./edges";
import { splitReply } from "./reply";
import type { ChatItem } from "./store";

/** A pause long enough to start a new stretch of the conversation, which gets its own time. */
export const STAMP_GAP = 15 * 60 * 1000;

/** The start of the local clock hour `ms` is in. */
function startOfHour(ms: number): number {
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}

/**
 * Whether a message sent at `at` gets a time over it, after one sent at `previous` (none: it opens the chat): after a pause of STAMP_GAP, or when it is
 * the first in a new clock hour, so a long pile of messages always has times at least hourly. This is the one rule, for the main chat and Remote.
 */
export function stampsBefore(previous: number | undefined, at: number): boolean {
  if (!(at > 0)) return false;
  if (previous === undefined || !(previous > 0)) return true;
  return at - previous >= STAMP_GAP || startOfHour(at) !== startOfHour(previous);
}

/** The clock time of one message, as shown beside it on hover and in its menu: "3:48 PM". The day is in the time over its stretch. */
export function clockLabel(at: number): string {
  return i18n.date(new Date(at), { hour: "numeric", minute: "2-digit" });
}

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The time over a message sent at `at`, read at `now`. */
export function stampLabel(at: number, now: number): string {
  const time = clockLabel(at);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 0) return time;
  if (days === 1) return t`Yesterday ${time}`;
  if (days < 7) {
    const weekday = i18n.date(new Date(at), { weekday: "long" });
    return t`${weekday} ${time}`;
  }
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  const day = i18n.date(new Date(at), sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
  return t`${day} at ${time}`;
}

/** A message's day and time, at the head of its menu on a computer (./HoverActions.tsx): "Today at 3:48 PM", "Yesterday at …", "Monday at …", "Nov 12 at …". */
export function menuTimeLabel(at: number, now: number): string {
  const time = clockLabel(at);
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY);
  if (days <= 0) return t`Today at ${time}`;
  if (days === 1) return t`Yesterday at ${time}`;
  if (days < 7) {
    const weekday = i18n.date(new Date(at), { weekday: "long" });
    return t`${weekday} at ${time}`;
  }
  return stampLabel(at, now);
}

/** When a row was said, for the times between messages: yours when sent, Sylo's when its turn began; Sylo's first-run greeting has none. */
export function timeOf(item: ChatItem | undefined): number | undefined {
  if (!item) return undefined;
  if (item.kind === "user") return item.at;
  return item.trigger === "first-run" ? 0 : item.startedAt;
}

/**
 * Whether row `id` ends its speaker's run: no bubble of theirs right under it (a time between, the dots, a ledger, a quote or
 * anything under the bubble breaks a run). Only that bubble keeps its tail corner, as in Messages.
 */
export function endsRun(items: readonly ChatItem[], id: string): boolean {
  return endsRunAt(
    items,
    items.findIndex((it) => it.id === id),
  );
}

/** Whether the row at `i` ends its speaker's run (`endsRun`), for one who knows where it is. */
export function endsRunAt(items: readonly ChatItem[], i: number): boolean {
  const it = items[i];
  const next = items[i + 1];
  return !it || !next || !continuesRun(it, next);
}

/**
 * Whether `next` continues the run `prev` is in: the same speaker, with nothing between the two that ends a run. It is the one definition of a run: ./row-gap spaces
 * the rows by it (4 inside a run, 16 at a break) and `endsRunAt` keeps the tail corner for the bubble it does not hold for.
 */
export function continuesRun(prev: ChatItem, next: ChatItem): boolean {
  if (next.kind !== prev.kind) return false;
  if (prev.kind === "user" && prev.delivery === "not_sent") return false;
  // a reply's quote stands over its bubble, yours or your Sylo's (client protocol, rule 261)
  if (splitReply(next.text).quote) return false;
  if (prev.kind === "assistant" && (prev.requests?.length || prev.cards?.length || prev.artifacts?.length || prev.approval)) return false;
  if (next.kind === "assistant" && (!next.text || next.steps.length > 0)) return false;
  // a card on either side (a note, page, to-do, call, chip or kept card too) is a run's end, whatever kind it is
  if (edgesOf(prev).bottom === "card" || edgesOf(next).top === "card") return false;
  return !stampsBefore(timeOf(prev), timeOf(next) ?? 0);
}

/**
 * The row right over row `id` when nothing stands between the two (no time over `id`), or null: at the top of the chat, or under a time.
 * A reaction's chip on `id` may be drawn up over that row; over a time it never is.
 */
export function rowOver(items: readonly ChatItem[], id: string): string | null {
  return rowOverAt(
    items,
    items.findIndex((it) => it.id === id),
  );
}

/** The row right over the row at `i` (`rowOver`), for one who knows where it is. */
export function rowOverAt(items: readonly ChatItem[], i: number): string | null {
  const above = items[i - 1];
  if (!above || stampsBefore(timeOf(above), timeOf(items[i]) ?? 0)) return null;
  return above.id;
}
