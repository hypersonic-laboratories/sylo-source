// What `type` writes into a date or time input (`<input type=time>` and its kin), whose segments Chrome shows as spinbuttons: the text a person or a
// model writes, as the value string the input's own value holds, or undefined for text this does not read (the keys then go as they are).

export const TEMPORAL_TYPES: ReadonlySet<string> = new Set(["time", "date", "datetime-local", "month"]);

const pad = (digits: string): string => digits.padStart(2, "0");

function timeOf(text: string): string | undefined {
  const match = text.trim().match(/^(\d{1,2})(?::?(\d{2}))?(?::(\d{2}))?\s*(?:([ap])\.?(?:m\.?)?)?$/i);
  if (!match) {
    return undefined;
  }
  const [, hourText = "", minuteText, secondText, meridiem] = match;
  let hour = Number(hourText);
  const minute = Number(minuteText ?? "0");
  const second = Number(secondText ?? "0");
  if (meridiem !== undefined) {
    if (hour < 1 || hour > 12) {
      return undefined;
    }
    hour = (hour % 12) + (meridiem.toLowerCase() === "p" ? 12 : 0);
  }
  if (hour > 23 || minute > 59 || second > 59) {
    return undefined;
  }
  return `${pad(String(hour))}:${pad(String(minute))}${secondText === undefined ? "" : `:${pad(secondText)}`}`;
}

function dateOf(text: string): string | undefined {
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const us = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const [year, month, day] = iso ? [iso[1], iso[2], iso[3]] : [us?.[3], us?.[1], us?.[2]];
  if (year === undefined || month === undefined || day === undefined) {
    return undefined;
  }
  const parsed = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return parsed.getUTCFullYear() === Number(year) && parsed.getUTCMonth() === Number(month) - 1 && parsed.getUTCDate() === Number(day)
    ? `${year}-${pad(month)}-${pad(day)}`
    : undefined;
}

/** The value string for `text` in an input of `type`, or undefined when the text is not one this reads. Empty text clears. */
export function temporalValue(type: string, text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed === "") {
    return "";
  }
  if (type === "time") {
    return timeOf(trimmed);
  }
  if (type === "date") {
    return dateOf(trimmed);
  }
  if (type === "month") {
    const match = trimmed.match(/^(\d{4})-(\d{1,2})$/);
    return match && Number(match[2]) >= 1 && Number(match[2]) <= 12 ? `${match[1]}-${pad(match[2] ?? "")}` : undefined;
  }
  if (type === "datetime-local") {
    const [datePart = "", timePart = "", ...rest] = trimmed.split(/[T ](.*)/s);
    const date = dateOf(datePart);
    const time = timeOf(timePart);
    return rest.every((each) => each === "") && date !== undefined && time !== undefined ? `${date}T${time}` : undefined;
  }
  return undefined;
}
