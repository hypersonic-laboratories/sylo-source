/**
 * The language of the app: the provider at the root. It reads the person's choice (Settings → Appearance → Language, kept on this device) and the
 * device's language, shows the app in the one they make, and draws every screen that reads the language again when either changes. No restart.
 */
import { I18nProvider } from "@lingui/react";
import { useLocales } from "expo-localization";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { Platform } from "react-native";

import { useLook } from "@/state/look";
import { hasLocale, i18n, loadLocale, onLocaleShown, retryLocale, setLocale } from "./index";
import { resolveLocale } from "./locales";

/** The language to show now: the choice over the device's. */
export function useLocale() {
  const choice = useLook((s) => s.language);
  const device = useLocales()[0]?.languageTag;
  return resolveLocale(choice, device);
}

/** How long a Korean or Spanish reader's first frame waits for the catalog on the web before it draws in English: a hinted catalog chunk (~180 KB br) is in
 * well before the app's own scripts on Slow 4G; this only stops a stalled or slow download from holding the whole app back. */
export const FIRST_FRAME_WAIT_MS = 2000;

export function LanguageProvider({ children }: { children: ReactNode }) {
  const locale = useLocale();
  // why a state initialiser first: the first frame is already in the language; later changes go in an effect, as Lingui's provider draws again on the change
  useState(() => setLocale(locale));
  // the web fetches Korean and Spanish: the app's first frame waits for its catalog (the page's painted chat stays up meanwhile) up to FIRST_FRAME_WAIT_MS,
  // then draws in English and switches when the catalog comes; a catalog that cannot come shows English, never nothing
  const [ready, setReady] = useState(() => hasLocale(locale));
  useEffect(() => {
    if (ready) {
      return;
    }
    let live = true;
    const show = () => live && setReady(true);
    const cap = setTimeout(show, FIRST_FRAME_WAIT_MS);
    loadLocale(locale).then(show, show);
    return () => {
      live = false;
      clearTimeout(cap);
    };
  }, [ready, locale]);
  useEffect(() => {
    setLocale(locale);
  }, [locale]);
  // `lang` and line-breaking follow the language shown, not the one asked for while its catalog downloads
  const shown = useSyncExternalStore(
    onLocaleShown,
    () => i18n.locale,
    () => i18n.locale,
  );
  useEffect(() => {
    if (Platform.OS === "web" && typeof document !== "undefined") {
      document.documentElement.lang = shown;
      // Korean is written with spaces between words: a line breaks there and never inside a word, as it does in a Korean app
      document.documentElement.style.wordBreak = shown === "ko" ? "keep-all" : "";
    }
  }, [shown]);
  // a download that failed is asked for again when the person picks a language again (even the same one), or the page comes back online or into view
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined" || typeof document === "undefined") {
      return;
    }
    const visible = () => document.visibilityState === "visible" && retryLocale();
    const stopLook = useLook.subscribe(retryLocale);
    window.addEventListener("online", retryLocale);
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopLook();
      window.removeEventListener("online", retryLocale);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);
  return ready ? <I18nProvider i18n={i18n}>{children}</I18nProvider> : null;
}

export { useLanguageUpdates } from "./updates";
