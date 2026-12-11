// biome-ignore-all lint/security/noSecrets: Korean and Spanish words of the chat, not secrets.
// The line your Sylo says once a window when the week's Sparks near their end (`AccountSpend`'s `weekLow`), in the person's language: the words the plan card
// says at the same point, with when they refill counted from now, since the object does not hold the person's time zone to name the day.

import { type NoticeLanguage, noticeLanguage } from "./notice-words.ts";

const DAY_MS = 24 * 60 * 60_000;

/** The week as the line reads it: Sparks used and the window's limit, and when it renews (ms since the epoch). */
export interface WeekStanding {
  readonly used: number;
  readonly limit: number;
  readonly renews: number;
}

interface Words {
  readonly line: (left: number, when: string) => string;
  readonly soon: string;
  readonly days: (n: number) => string;
}

const WORDS: Readonly<Record<NoticeLanguage, Words>> = Object.freeze({
  en: Object.freeze({
    line: (left: number, when: string) => `About ${left}% of this week's Sparks left. They refill ${when}.`,
    soon: "within a day",
    days: (n: number) => (n === 1 ? "in about a day" : `in about ${n} days`),
  }),
  ko: Object.freeze({
    line: (left: number, when: string) => `이번 주 스파크가 약 ${left}% 남았어요. ${when} 다시 채워져요.`,
    soon: "하루 안에",
    days: (n: number) => `약 ${n}일 뒤에`,
  }),
  es: Object.freeze({
    line: (left: number, when: string) => `Te queda cerca del ${left}% de los Sparks de esta semana. Se renuevan ${when}.`,
    soon: "en menos de un día",
    days: (n: number) => (n === 1 ? "en más o menos un día" : `en más o menos ${n} días`),
  }),
});

/** What is left of the week, as a whole percent of at least 1, and when it refills, in `language` (a tag; English for one not held). */
export function weekLowLine(week: WeekStanding, now: number, language: string | undefined): string {
  const words = WORDS[noticeLanguage(language)];
  const left = Math.max(1, Math.round((1 - week.used / week.limit) * 100));
  const until = week.renews - now;
  const when = until < DAY_MS ? words.soon : words.days(Math.round(until / DAY_MS));
  return words.line(left, when);
}
