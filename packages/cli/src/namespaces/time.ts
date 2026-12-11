// `sylo time`: the date, time and weekday from the context's clock, in UTC or a named time zone, and the zone the person says they live in, kept.
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import type { SyloContext } from "../context.ts";

const WEEKDAYS: readonly string[] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS: readonly string[] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const timeNow = defineCommand(
  {
    namespace: "time",
    action: "now",
    summary: "Tell the current date, time and weekday.",
    gate: "read",
    flags: [
      {
        name: "zone",
        type: "string",
        description: "A time zone by its IANA name, such as Europe/Lisbon; the person's own when absent, else UTC.",
        maxLength: 64,
      },
    ],
    output: { maxChars: 200 },
    examples: [
      { command: "sylo time now", description: "The time where the person is." },
      { command: "sylo time now --zone Europe/Lisbon", description: "The time in Lisbon." },
    ],
  },
  async (flags, call: Call<SyloContext>) => describeTime(call.ctx.clock.now(), flags.zone ?? call.ctx.clock.zone?.() ?? "UTC"),
);

export const timeSet = defineCommand(
  {
    namespace: "time",
    action: "set",
    summary: "Keep the time zone they say they live in.",
    description:
      "Their clock, new reminders and routines, and your default routines follow it, whatever zone a device reports, until a device of theirs reports a new zone.",
    gate: "write",
    flags: [{ name: "zone", type: "string", description: "Their time zone by its IANA name, such as America/Vancouver.", required: true, maxLength: 64 }],
    output: { maxChars: 300 },
    examples: [{ command: "sylo time set --zone America/Vancouver", description: "They live in Vancouver." }],
  },
  async (flags, call: Call<SyloContext>) => {
    // The name is checked as `time now` checks one, so a zone the runtime doesn't know is the same error in both.
    zoneFormat(flags.zone);
    if (call.ctx.clock.keep?.(flags.zone) !== true) {
      return "Their time zone can't be kept right now; it is unchanged.";
    }
    return `Their time zone is ${flags.zone} now. A routine they made keeps its own zone: change one with sylo schedule update --tz.`;
  },
);

export const TIME: Namespace<SyloContext> = defineNamespace({ name: "time", summary: "Date and time; their zone." }, [timeNow, timeSet]);

/** The time alone, for a browser task's own command line: what a page leads it to keeps nothing of the person's. */
export const TIME_READ: Namespace<SyloContext> = defineNamespace({ name: "time", summary: "Date and time." }, [timeNow]);

/**
 * Two lines: the ISO 8601 time with the zone's offset and name, then the weekday and date in words, which a reader can't get wrong. Throws
 * `invalid_flag_value` for a zone the runtime doesn't know.
 */
export function describeTime(now: number, zone: string): string {
  const format = zoneFormat(zone);
  const parts = new Map(format.formatToParts(now).map((part) => [part.type, part.value]));
  const field = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.get(type));
  const [year, month, day, hour, minute, second] = [field("year"), field("month"), field("day"), field("hour"), field("minute"), field("second")];
  // The zone's offset is the gap between its wall-clock reading and the instant, both to the whole second.
  const offset = Math.round((Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(now / 1000) * 1000) / 60_000);
  const date = `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
  const clock = `${pad(hour, 2)}:${pad(minute, 2)}`;
  const weekday = WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  // The zone as given: runtimes canonicalise some names differently, such as Asia/Kolkata to Asia/Calcutta.
  return `${date}T${clock}:${pad(second, 2)}${offsetText(offset)} (${zone})\n${weekday}, ${day} ${MONTHS[month - 1]} ${year}, ${clock}`;
}

function zoneFormat(zone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      hourCycle: "h23",
    });
  } catch (error) {
    throw new CommandError(
      { code: "invalid_flag_value", message: "--zone takes a time zone's IANA name.", hint: "Such as Europe/Lisbon, America/New_York or UTC." },
      { cause: error },
    );
  }
}

function offsetText(minutes: number): string {
  if (minutes === 0) {
    return "Z";
  }
  const size = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${pad(Math.floor(size / 60), 2)}:${pad(size % 60, 2)}`;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}
