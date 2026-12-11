// The languages Sylo's emails are written in, and how a request or a user's row picks one.

/** The languages an email can be written in; English is the source text and the fallback. */
export type EmailLanguage = "en" | "ko" | "es";

export const EMAIL_LANGUAGES: readonly EmailLanguage[] = ["en", "ko", "es"];

/**
 * The language of an `Accept-Language` header: the first range, in q order, whose primary tag is ko or es, but only if no English range outranks it.
 * Anything else (another language, `*`, nothing) is English. A sign-in keeps it on the user's row (`users.lang`) for the emails that come with no
 * request to read it from (the nudge, the purge's confirmation, a notice the outbox sends); it is never logged.
 */
export function emailLanguage(header: string | undefined): EmailLanguage {
  const ranges = (header ?? "")
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const weight = params.map((param) => param.trim().toLowerCase()).find((param) => param.startsWith("q="));
      const q = weight === undefined ? 1 : Number(weight.slice(2));
      return { primary: tag.trim().toLowerCase().split("-")[0] ?? "", q: Number.isNaN(q) ? 0 : q, index };
    })
    .filter((range) => range.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  const first = ranges.find((range) => range.primary === "ko" || range.primary === "es" || range.primary === "en");
  return first?.primary === "ko" || first?.primary === "es" ? first.primary : "en";
}

/** A language a user's row holds, or English for none or anything else. */
export function storedLanguage(value: string | null | undefined): EmailLanguage {
  return value === "ko" || value === "es" ? value : "en";
}

/** A day and a time in UTC as Sylo's emails write them: `21 October 2026 at 09:46 UTC`, `2026년 10월 21일 09:46 UTC`, `21 de octubre de 2026 09:46 UTC`. */
export function dayAndTime(at: number, language: EmailLanguage): string {
  const locale = { en: "en-GB", ko: "ko-KR", es: "es-419" }[language];
  const day = new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(at);
  const time = new Intl.DateTimeFormat(locale, { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  return language === "en" ? `${day} at ${time} UTC` : `${day} ${time} UTC`;
}
