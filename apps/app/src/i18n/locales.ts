/**
 * The languages the app is written in, and how a device's language or the person's choice becomes one of them: pure, no React, no React Native (node tests load it).
 *
 * English is the source language: its text is the message id, inline where it is used. A language without a catalog falls back to English.
 */

export const LOCALES = ["en", "ko", "es"] as const;
export type Locale = (typeof LOCALES)[number];

/** What Settings → Appearance → Language can hold: follow the device, or one language. */
export type LanguageChoice = "system" | Locale;
export const LANGUAGE_CHOICES: readonly LanguageChoice[] = ["system", ...LOCALES];

/** Each language in its own name, whatever language the app is showing (a person who cannot read the current one can still find theirs). */
export const LANGUAGE_NAMES: Record<Locale, string> = { en: "English", ko: "한국어", es: "Español" };

/** A stored or typed value as a choice: anything unknown follows the device. */
export function languageChoiceOf(raw: unknown): LanguageChoice {
  return typeof raw === "string" && (LOCALES as readonly string[]).includes(raw) ? (raw as Locale) : "system";
}

/** The language of a BCP 47 tag ("ko-KR", "es-MX", "en_US"): Korean for any ko*, Spanish for any es*, English for everything else. */
export function localeOfTag(tag: string | null | undefined): Locale {
  const language = /^([a-z]{2,3})(?:[-_]|$)/i.exec(tag ?? "")?.[1]?.toLowerCase();
  return language === "ko" || language === "es" ? language : "en";
}

/** The language the app shows: the person's choice, else the device's first language. */
export function resolveLocale(choice: LanguageChoice, deviceTag: string | null | undefined): Locale {
  return choice === "system" ? localeOfTag(deviceTag) : choice;
}
