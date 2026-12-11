/**
 * The phone step's countries. The table itself (ISO region, name, calling code, national grouping, example number) lives in `@sylo/protocol/client/phone-countries`, one table
 * for the app and for the code that checks a phone number by its country code; this file holds what needs the device: its region and the picker's "Suggested" group.
 */

import { BY_ISO, type Country } from "@sylo/protocol/client/phone-countries";
import { Platform, Settings } from "react-native";

export { COUNTRIES, type Country, countryFor, countryFromInternational, flagOf } from "@sylo/protocol/client/phone-countries";

/**
 * The device's region. iOS: NSUserDefaults' AppleLocale ("en_CA", "fr_CA@rg=cazzzz"), then Intl,
 * then navigator on web. Unknown -> 'US'. (expo-localization is not in this binary.)
 */
export function deviceRegion(): string {
  const tryLocale = (loc: unknown): string | null => {
    if (typeof loc !== "string") return null;
    const rg = /@rg=([a-z]{2})/i.exec(loc);
    if (rg) return rg[1].toUpperCase();
    const m = /^[a-z]{2,3}[-_](?:[A-Za-z]{4}[-_])?([A-Z]{2})\b/i.exec(loc);
    return m ? m[1].toUpperCase() : null;
  };
  let region: string | null = null;
  try {
    if (Platform.OS === "ios") region = tryLocale(Settings.get("AppleLocale"));
  } catch {}
  if (!region) {
    try {
      region = tryLocale(Intl.DateTimeFormat().resolvedOptions().locale);
    } catch {}
  }
  if (!region && Platform.OS === "web" && typeof navigator !== "undefined") region = tryLocale(navigator.language);
  return region && BY_ISO.has(region) ? region : "US";
}

/**
 * The picker's "Suggested" group: Canada and the United States first (Sylo's home market), plus the
 * device's region when it is neither. Deduped, in that order.
 */
export function suggestedCountries(region = deviceRegion()): Country[] {
  const isos = [...new Set([region === "CA" || region === "US" ? null : region, "CA", "US"].filter(Boolean) as string[])];
  return isos.map((i) => BY_ISO.get(i)).filter(Boolean) as Country[];
}
