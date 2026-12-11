/**
 * The translation runtime: one Lingui instance, with each language's catalog brought in when it is first shown (./catalogs.ts: the phones parse only the
 * language a person sees; the web fetches Korean and Spanish as chunks of their own).
 *
 *   import { t, msg } from "@lingui/core/macro";   // in a component or a plain function: t`Settings`
 *   setLocale("ko");                                // every screen that reads the language draws again
 *
 * `pnpm i18n:extract` reads the macros out of src into src/locales/<language>/<area>.po and compiles them to <area>.ts beside it.
 * The macros turn into message calls at build time (babel.config.js), so a string with no translation shows its English.
 */
import { i18n, type Messages } from "@lingui/core";

import { catalogOf } from "./catalogs";
import type { Locale } from "./locales";
import { installPluralRules } from "./plural-rules";

// why before any message: plural messages read Intl.PluralRules, which Hermes lacks
installPluralRules();

const loaded = new Set<Locale>();
const arriving = new Map<Locale, Promise<void>>();
/** The language last asked for: a catalog that arrives after another was asked for is kept, not shown. */
let wanted: Locale = "en";

function keep(locale: Locale, messages: Messages): void {
  i18n.load(locale, messages);
  loaded.add(locale);
}

/** Whether `locale`'s catalog is in, so a screen can be drawn in it now. */
export function hasLocale(locale: Locale): boolean {
  return loaded.has(locale);
}

/** Brings `locale`'s catalog in (at once, or the web's download of it); resolves when it is in. A download that fails is tried again by the next call. */
export function loadLocale(locale: Locale): Promise<void> {
  if (loaded.has(locale)) {
    return Promise.resolve();
  }
  const pending = arriving.get(locale);
  if (pending !== undefined) {
    return pending;
  }
  const catalog = catalogOf(locale);
  if (!(catalog instanceof Promise)) {
    keep(locale, catalog);
    return Promise.resolve();
  }
  const download = catalog.then((messages) => keep(locale, messages)).finally(() => arriving.delete(locale));
  arriving.set(locale, download);
  return download;
}

void loadLocale("en");
// why English first: a words function can run before any screen does (a test, a notification), and Lingui throws when no language is active
i18n.activate("en");

/**
 * Shows the app in `locale`; the screens under the provider (i18n/Provider.tsx) draw again. A catalog still downloading (the web's Korean and Spanish) is
 * shown when it is in, unless another language was asked for meanwhile; until then the app stays in the language it shows.
 */
export function setLocale(locale: Locale): void {
  wanted = locale;
  if (!loaded.has(locale)) {
    const download = loadLocale(locale);
    if (!loaded.has(locale)) {
      download.then(
        () => wanted === locale && i18n.locale !== locale && i18n.activate(locale),
        () => undefined,
      );
      return;
    }
  }
  if (i18n.locale !== locale) {
    i18n.activate(locale);
  }
}

/** Asks again for the language last asked for when its download failed (the person picks it again, the page comes back online or is shown again). */
export function retryLocale(): void {
  if (!(loaded.has(wanted) || arriving.has(wanted))) {
    setLocale(wanted);
  }
}

/** Calls `listener` whenever the language shown changes; returns how to stop. */
export function onLocaleShown(listener: () => void): () => void {
  return i18n.on("change", listener);
}

export { i18n };
