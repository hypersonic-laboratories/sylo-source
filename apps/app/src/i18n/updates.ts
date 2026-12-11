import { LinguiContext } from "@lingui/react";
import { useContext } from "react";

import { i18n } from "./index";

/**
 * For a screen whose words are read from plain functions or constants and not through `useLingui` (`t` from "@lingui/core/macro"): it draws again when the language
 * changes. Call it at the top of the component. It lives apart from Provider so a component that only needs it does not load expo-localization and the look store.
 * Where no provider is mounted (a render test of one screen) it reads nothing and the words are the active language's.
 */
export function useLanguageUpdates(): void {
  useContext(LinguiContext);
}

/** The language on screen now, as the provider holds it: for a memo that must be made again when it changes. */
export function useActiveLocale(): string {
  return useContext(LinguiContext)?.i18n.locale ?? i18n.locale;
}
