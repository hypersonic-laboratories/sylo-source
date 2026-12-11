/**
 * Dev only: the Journal's calm states on the sample-data build, by `?journal=` on the route (a reason, or one of the cases below), so each can be
 * looked at without making your Sylo refuse something. Never reached in a release build (`__DEV__`), and only the sample-data build has no real source to spoil.
 *
 *   /sylo?section=journal&journal=locked          the first page is refused (also offline, busy, unavailable, unsupported, unknown)
 *   /sylo?section=journal&journal=empty           a Sylo that did nothing yet
 *   /sylo?section=journal&journal=day-busy        the days come, a day's entries are refused (also day-locked, day-offline)
 *   /sylo?section=journal&journal=more-offline    the first page comes, the next is refused (also more-busy)
 *   /sylo?section=journal&journal=plain           words that look like a link, an address and a phone number, which must stay plain text
 *   /sylo?section=journal&journal=run-unknown     a run's sheet finds nothing (also run-busy, run-offline, run-locked)
 */
import { JournalRefusal, type JournalSource, type JournalWhy } from "./types";

const WHYS: readonly JournalWhy[] = ["offline", "locked", "busy", "unknown", "unavailable", "unsupported"];
const isWhy = (word: string | undefined): word is JournalWhy => WHYS.includes(word as JournalWhy);

/** `source`, spoiled as `state` says; `source` itself when `state` names nothing. */
export function devJournal(source: JournalSource, state: string | undefined): JournalSource {
  if (!state) return source;
  const [where = "", reason] = state.includes("-") ? (state.split("-") as [string, string]) : [state, undefined];
  const refuse = (why: string | undefined) => Promise.reject(new JournalRefusal(isWhy(why) ? why : "unavailable"));
  if (state === "plain") return { ...source, list: async (before) => plainPage(await source.list(before)) };
  if (state === "empty") return { ...source, list: async () => ({ days: [], more: false }) };
  if (isWhy(state)) return { ...source, list: () => refuse(state) };
  if (where === "day") return { ...source, day: () => refuse(reason) };
  if (where === "more") {
    return { ...source, list: (before) => (before ? refuse(reason) : source.list(before)) };
  }
  if (where === "run") return { ...source, run: () => refuse(reason) };
  return source;
}

const LOOKS = "dr@example.com, 415 555 0100 and https://example.com/a?b=1 on 2026-10-16 at 5 PM";

/** A page whose summaries and entries say things that a text view might turn into links: they must be drawn as they are. */
function plainPage(page: Awaited<ReturnType<JournalSource["list"]>>): Awaited<ReturnType<JournalSource["list"]>> {
  return {
    ...page,
    days: page.days.map((day) => ({
      ...day,
      ...(day.summary === undefined ? {} : { summary: `Today I wrote ${LOOKS}.` }),
      ...(day.entries === undefined
        ? {}
        : { entries: day.entries.map((entry) => ({ ...entry, p: { ...entry.p, title: LOOKS, what: LOOKS, subject: LOOKS } })) }),
    })),
  };
}
