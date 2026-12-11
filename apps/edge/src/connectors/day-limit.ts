// What the model is told when the person's day of connecting apps (new links) is used up (connectors spec, rule 61): the cause in plain words,
// when it ends in the person's own time, and that nothing more will get through until then. The day is the UTC day the cap counts in
// (`composio/limits.ts`), so it ends at the next UTC midnight, which is a different hour for each person. Nothing here holds anything of a call.

const DAY_MS = 86_400_000;

function noonOr(time: string): string {
  return time === "12:00 pm" ? "noon" : time;
}

/** The next 00:00 UTC after `now`: when the cap's day turns over. */
export function dayResetsAt(now: number): number {
  return Math.floor(now / DAY_MS) * DAY_MS + DAY_MS;
}

/** The IANA `zone` if `Intl` knows it, else none. */
function knownZone(zone: string | undefined): string | undefined {
  if (zone === undefined) {
    return undefined;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return undefined;
  }
}

/** The clock time and the calendar day in `zone` (UTC where the person's is unknown), as `date` is the day's key. */
function inZone(at: number, zone: string | undefined): { readonly time: string; readonly date: string } {
  const timeZone = zone ?? "UTC";
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).format(at).replace(/[\u00a0\u202f]/g, " ");
  const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return { time: time.toLowerCase(), date };
}

/** When the day's cap ends, said for the person: "at 5:00 pm today", "at 8:00 am tomorrow", or "at midnight UTC" where their zone is unknown. */
export function resetWords(now: number, zone: string | undefined): string {
  const known = knownZone(zone);
  if (known === undefined) {
    return "at midnight UTC";
  }
  const reset = inZone(dayResetsAt(now), known);
  // "12:00 am" and "12:00 pm" are read the wrong way round as often as not; and the midnight that ends this day is "tonight", as "midnight
  // tomorrow" is read as the end of the next one.
  if (reset.time === "12:00 am") {
    return "at midnight tonight";
  }
  return `at ${noonOr(reset.time)} ${reset.date === inZone(now, known).date ? "today" : "tomorrow"}`;
}

/**
 * The refusal the model reads when the day's calls are used up. Its parts stay within the error format's 200 characters (`formatError` throws
 * past it): the test holds them across zones, as only the message varies.
 */
export function dayLimitError(now: number, zone: string | undefined): { readonly code: "limit_reached"; readonly message: string; readonly hint: string } {
  const when = resetWords(now, zone);
  return {
    code: "limit_reached",
    message: `Today's limit on calls to the person's connected apps is used up, so none is sent or fetched until it resets ${when}.`,
    hint: "Stop: commands for these connected apps all fail the same way until then, so don't retry them. Tell them once when it resets, and what works now: this chat, notes, memory, files, the web.",
  };
}
