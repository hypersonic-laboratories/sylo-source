// Reminders: a line of the person's own words shown to them at a time (the client protocol, rules 877 to 881). A reminder runs no model turn and no
// command, reads nothing, reaches nobody and sends nothing to anyone else, so no device signs it; the person's own turn sets it, and they see and
// cancel it in their Tasks. This file is what the frames, the server and the clients share: the limits, the spellings and the clean text.
//
// A reminder's text is content: it says what the person means to do. It travels only in frames to their own connections, sealed in the object and
// in the notice of one notification, and never in a log line, an error report, diagnostics or analytics.
import * as z from "zod";
import { REQUEST_ID } from "./requests.ts";
import { cleanTodoName } from "./todos.ts";

/**
 * The minor that added reminders (rules 877 to 881): `reminders` and `reminder_cancel`. The highest, so `PROTOCOL_MINOR` and the server's follow it.
 * This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const REMINDERS_MINOR = 89;

/**
 * The minor that added the schedule of a reminder (rule 878) and `dates` to a routine's schedule (rule 114): a reminder at several times a day,
 * on some weekdays or on days of the month, and a routine that runs on days of the month. A connection below it is told the nearest `repeat` of a
 * reminder and is sent no routine that names `dates`. The highest, so `PROTOCOL_MINOR` and the server's follow it.
 */
export const SCHEDULE_DATES_MINOR = 155;

/** A reminder's id: `m-` and ten random base32 characters, opaque. */
export const REMINDER_ID = /^m-[a-z2-7]{10}$/;
/** The most active reminders a person holds (rule 877). */
export const MAX_REMINDERS = 20;
/**
 * How long a one-time reminder stays in the object's table after it fired (rule 878), sealed as before, so "was it set?" is answered by what fired and
 * not read as never set: today and yesterday, the span a person asks back over. Not in the `reminders` frame; deleted on the alarm after it.
 */
export const FIRED_KEPT_MS = 48 * 3_600_000;
/** The longest text of a reminder, in characters: a to-do title's limit. */
export const MAX_REMINDER_TEXT = 120;
/** How a reminder repeats (rule 877): every day, Monday to Friday, or the same weekday each week. Without one it fires once. */
export const reminderRepeats = ["daily", "weekdays", "weekly"] as const;
export type ReminderRepeat = (typeof reminderRepeats)[number];

/**
 * The words of a reminder as the wire takes them: one line of up to `MAX_REMINDER_TEXT` characters, trimmed, with no control character, bidi
 * override or lone surrogate and something to see in it. Undefined when it is none of that, and for nothing.
 */
export function cleanReminderText(words: string): string | undefined {
  const clean = cleanTodoName(words);
  // A line or paragraph separator ends a line as a newline does.
  return clean === undefined || clean === "" || /[\p{Zl}\p{Zp}]/u.test(clean) ? undefined : clean;
}

// A reminder's words are prose of one line; its zone is an IANA name as the key release spec's schedules write one.
const text = z
  .string()
  .min(1)
  .max(MAX_REMINDER_TEXT)
  .refine((value) => cleanReminderText(value) === value, "one clean line");
/** The shape of a zone name a reminder keeps: an IANA name, never an offset such as +05:00. */
export const REMINDER_ZONE = /^[A-Za-z][A-Za-z0-9_+/-]{0,63}$/;
const zone = z.string().regex(REMINDER_ZONE);
const id = z.string().regex(REMINDER_ID);
const strictlyIncreasing = (values: readonly number[]) => values.every((value, index) => index === 0 || value > (values[index - 1] ?? value));
/** The days of the month of a schedule (the key release spec, rule 8): 1 to 31 increasing, then -1, the month's last day, if at all. */
export const scheduleDatesSchema = z
  .array(z.int().min(-1).max(31))
  .min(1)
  .max(32)
  .refine((dates) => {
    const rest = dates.at(-1) === -1 ? dates.slice(0, -1) : dates;
    return rest.every((date) => date >= 1) && strictlyIncreasing(rest);
  }, "days of the month increase, the last day at the end");
/**
 * When a repeating reminder fires (rule 878), in the key release spec's terms (rule 8) on the clock of the reminder's own `zone`: its times of day in
 * minutes after midnight, and the weekdays or the days of the month, never both. Absent, it repeats as `repeat` says, or fires once.
 */
export const reminderScheduleSchema = z
  .strictObject({
    at: z.array(z.int().min(0).max(1439)).min(1).max(48).refine(strictlyIncreasing, "times strictly increase"),
    days: z.array(z.int().min(1).max(7)).min(1).max(7).refine(strictlyIncreasing, "days strictly increase").exactOptional(),
    dates: scheduleDatesSchema.exactOptional(),
  })
  .refine((schedule) => schedule.days === undefined || schedule.dates === undefined, "weekdays or days of the month, not both");
export type ReminderScheduleWire = z.infer<typeof reminderScheduleSchema>;

/** One reminder in the list (rule 878): when it next fires, where its clock is, how it repeats, and its words once keys can open them. */
export const listedReminderSchema = z.strictObject({
  id,
  at: z.int().min(0),
  zone,
  repeat: z.enum(reminderRepeats).exactOptional(),
  // From `SCHEDULE_DATES_MINOR` on, when it repeats, whole (rule 878): `repeat` stays beside it for the nearest of the three, where one fits.
  schedule: reminderScheduleSchema.exactOptional(),
  text: text.exactOptional(),
  // Capability `requests` (rule 1173): the record of the contact's card it was made from; its `text` is then the fixed words.
  request: z.string().regex(REQUEST_ID).exactOptional(),
});

/** The person's active reminders, soonest first, to every connection of minor 89 or more (rule 878); `text` is absent while no keys can open it. */
export const remindersFrameSchema = z
  .strictObject({ type: z.literal("reminders"), reminders: z.array(listedReminderSchema).max(MAX_REMINDERS) })
  .refine((frame) => new Set(frame.reminders.map((each) => each.id)).size === frame.reminders.length, "no id twice");

/** A device cancels a reminder (rule 879); a set, so one sent again changes nothing, and it is answered by the next `reminders`. */
export const reminderCancelFrameSchema = z.strictObject({ type: z.literal("reminder_cancel"), id });

export type ListedReminder = z.infer<typeof listedReminderSchema>;
export type RemindersFrame = z.infer<typeof remindersFrameSchema>;
export type ReminderCancelFrame = z.infer<typeof reminderCancelFrameSchema>;

/** The frames of reminders, by who sends them. */
export const REMINDER_CLIENT_TYPES = ["reminder_cancel"] as const;
export const REMINDER_SERVER_TYPES = ["reminders"] as const;
